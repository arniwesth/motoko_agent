#!/usr/bin/env python3
"""Regression tests for the contract classifier's fail-closed boundaries."""

import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import classify  # noqa: E402


class ClassifyTests(unittest.TestCase):
    def test_scan_preserves_requires_and_hashes_it(self) -> None:
        contracts = classify.scan(classify.SRC / "compress.ail")
        truncate = next(c for c in contracts if c.name == "truncate_with_suffix")
        self.assertEqual(("max_chars >= 0",), truncate.requires)

        changed = classify.Contract(
            module=truncate.module,
            name=truncate.name,
            params=truncate.params,
            ret=truncate.ret,
            requires=("max_chars > 0",),
            ensures=truncate.ensures,
            body=truncate.body,
        )
        self.assertNotEqual(truncate.contract_hash, changed.contract_hash)

    def test_both_probes_keep_the_original_requires(self) -> None:
        path = classify.SRC / "compress.ail"
        truncate = next(
            c for c in classify.scan(path) if c.name == "truncate_with_suffix"
        )
        source = classify.probe_source(path, [truncate])
        taut = source.split("pure func taut_truncate_with_suffix", 1)[1]
        taut, det = taut.split("pure func det_truncate_with_suffix", 1)

        self.assertIn("requires { max_chars >= 0 }", taut)
        self.assertIn(
            "requires { max_chars >= 0, _str_len(probe_result) <= max_chars }",
            det,
        )

    def test_precondition_only_ensures_classifies_as_tautology(self) -> None:
        fixture = HERE / "fixtures" / "precondition_tautology.ail"
        contract = classify.scan(fixture)[0]
        probe = classify.GEN / "precondition_tautology_probe.ail"
        classify.GEN.mkdir(parents=True, exist_ok=True)
        probe.write_text(classify.probe_source(fixture, [contract]))
        try:
            expected = {
                "taut_precondition_only",
                "det_precondition_only",
            }
            got = classify.verdicts(probe, expected)
        finally:
            probe.unlink(missing_ok=True)

        contract.taut = got["taut_precondition_only"][0]
        contract.det = got["det_precondition_only"][0]
        classify.classify([contract])
        self.assertEqual("tautology", contract.cls)

    def test_result_without_eq_drops_only_the_determine_probe(self) -> None:
        fixture = HERE / "fixtures" / "no_eq_result.ail"
        contract = classify.scan(fixture)[0]
        probe = classify.GEN / "no_eq_result_probe.ail"
        classify.GEN.mkdir(parents=True, exist_ok=True)
        try:
            no_det = classify.no_eq_det_probes(fixture, probe, [contract])
            got = classify.verdicts(probe, {"taut_dot_at"})
        finally:
            probe.unlink(missing_ok=True)

        self.assertEqual(frozenset({"dot_at"}), no_det)
        self.assertNotIn("det_dot_at", got)
        contract.taut = got["taut_dot_at"][0]
        contract.det = "NO-EQ"
        classify.classify([contract])
        # TAUT alone can rule out a tautology, never establish substantive.
        self.assertEqual("VIOLATION", contract.taut)
        self.assertEqual("unclassified", contract.cls)

    def test_error_verdict_is_fatal_even_with_zero_exit_status(self) -> None:
        completed = subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout=(
                "  \x1b[31m! ERROR\x1b[0m \x1b[1mprobe\x1b[0m\n"
                "    encoding error: unsupported body\n"
            ),
            stderr="",
        )
        with patch.object(classify.subprocess, "run", return_value=completed):
            with self.assertRaisesRegex(SystemExit, "reported ERROR for probe"):
                classify.verdicts(classify.SRC / "compress.ail", {"probe"})

    def test_qualified_verdicts_parse_and_a_bounded_proof_is_not_a_proof(self) -> None:
        # The three forms AILANG v1.0 prints (cmd/ailang/verify_print.go).
        completed = subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout=(
                "  \x1b[32m✓ VERIFIED (inductive: structural)\x1b[0m \x1b[1mind\x1b[0m  \x1b[2m4.2ms\x1b[0m\n"
                "  \x1b[32m✓ VERIFIED (bounded: depth 3)\x1b[0m \x1b[1mbnd\x1b[0m  \x1b[2m145.3ms\x1b[0m\n"
                "  \x1b[33m? INCONCLUSIVE (bounded: depth 3)\x1b[0m \x1b[1minc\x1b[0m\n"
            ),
            stderr="",
        )
        with patch.object(classify.subprocess, "run", return_value=completed):
            got = classify.verdicts(classify.SRC / "compress.ail", {"ind", "bnd", "inc"})
        self.assertEqual(("VERIFIED", 4.2), got["ind"])
        self.assertEqual(("BOUNDED", 145.3), got["bnd"])
        self.assertEqual(("INCONCLUSIVE", None), got["inc"])

        def cls(taut: str, det: str) -> str:
            c = classify.Contract(module="m", name="f", params="", ret="int",
                                  requires=(), ensures="result > 0", body="{ 1 }")
            c.taut, c.det = taut, det
            classify.classify([c])
            return c.cls

        self.assertEqual("unclassified", cls("BOUNDED", "VIOLATION"))
        self.assertEqual("unclassified", cls("VIOLATION", "BOUNDED"))
        self.assertEqual("unclassified", cls("INCONCLUSIVE", "VIOLATION"))
        self.assertEqual("substantive", cls("VIOLATION", "VIOLATION"))

    def test_missing_probe_verdict_is_fatal(self) -> None:
        completed = subprocess.CompletedProcess(
            args=[],
            returncode=1,
            stdout="parse error before verification\n",
            stderr="",
        )
        with patch.object(classify.subprocess, "run", return_value=completed):
            with self.assertRaisesRegex(SystemExit, "no verdict for probe"):
                classify.verdicts(classify.SRC / "compress.ail", {"probe"})


if __name__ == "__main__":
    unittest.main()
