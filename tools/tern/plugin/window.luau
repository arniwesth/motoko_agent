--!strict
-- Motoko companion plugin for Tern (window half).
-- Adds a custom tab icon for Motoko panes and a "New Motoko session" Command Palette entry.

tern.chrome.program_icon("motoko", "sparkle")

tern.command({
	id = "new-session",
	title = "New Motoko session",
	icon = "sparkle",
	group = "Motoko",
	run = function(cx)
		local pane = cx.session:focused()
		local cwd = pane and pane:cwd() or nil
		cx.layout:new_tab({
			cwd = cwd,
			command = "make run",
		})
	end,
})
