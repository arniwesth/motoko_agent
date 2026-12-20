/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/WelcomeCard.tsx

import { nativeRendering, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import { getMotokoHeaderBlob } from "../blobs.js";
import type { MotokoUIStore } from "../store.js";

export interface WelcomeCardProps {
  readonly store: MotokoUIStore;
}

export function WelcomeCard({ store }: WelcomeCardProps): JSXNode {
  const headerBlob = getMotokoHeaderBlob();

  const metadata = (): JSXNode => (
    <col gap="xs" grow={1}>
      <kv
        items={() => {
          const exts = store.loadedExtensions();
          const items: Array<{ k: string; v: string }> = [
            { k: "Model", v: store.model() || "—" },
            { k: "Profile", v: store.profile() },
            { k: "AILANG", v: store.ailangVersion() },
          ];
          if (store.brainVersion()) items.push({ k: "Core", v: `v${store.brainVersion()}` });
          if (store.branch()) items.push({ k: "Branch", v: store.branch() });
          if (exts.length > 0) items.push({ k: "Extensions", v: exts.join(", ") });
          return items;
        }}
      />
      <text
        spans={[
          { t: "Enter", s: "key" },
          { t: " send · ", s: "muted" },
          { t: "⇧Enter", s: "key" },
          { t: " newline · ", s: "muted" },
          { t: "/", s: "key" },
          { t: " commands · ", s: "muted" },
          { t: "^O", s: "key" },
          { t: " expand · ", s: "muted" },
          { t: "^T", s: "key" },
          { t: " thoughts · ", s: "muted" },
          { t: "Esc", s: "key" },
          { t: " interrupt", s: "muted" },
        ]}
      />
    </col>
  );

  return (
    <card
      key="welcome"
      chatPart="welcome"
      role="motoko.welcome"
      icon="sparkle"
      head="Motoko 素子"
      meta={() => `v${store.version}`}
    >
      <row role="motoko.welcome.body" gap="md" align="center">
        <Show when={() => nativeRendering() && headerBlob !== null}>
          <image
            key="header-portrait"
            role="motoko.welcome.portrait"
            blob={headerBlob!.blob}
            w={136}
            h={136}
            alt="Motoko 素子"
            actions={{ click: "zoom" }}
          />
        </Show>
        {metadata()}
      </row>
    </card>
  );
}
