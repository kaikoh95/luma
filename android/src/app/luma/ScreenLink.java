package app.luma;

/** Navigation links have an exact spelling, with no arguments or side effects. */
enum ScreenLink {
    WORKSPACE("workspace", ""), CHATS("chats", "/chats"), NOTES("notes", "/notes"),
    WORKFLOWS("workflows", "/workflows"), REMOTES("remotes", "/remotes/browsers"),
    BROWSERS("remotes/browsers", "/remotes/browsers"), DESKTOPS("remotes/desktops", "/remotes/desktops"),
    CONSTELLATION("constellation", "/constellation"), ACCOUNT("account", "/account"),
    HOME("home", false), GOALS("goals", true), CLIPBOARD("clipboard", true),
    SCHEDULES("schedules", true), SETTINGS("settings", false), USAGE("usage", true), PAIR("pair", false);

    private final String address;
    final boolean needsState;
    final String workspace;

    ScreenLink(String screen, boolean needsState) {
        this(screen, needsState, null);
    }

    ScreenLink(String screen, String path) {
        this(screen, false, WorkspacePolicy.HOME + path);
    }

    ScreenLink(String screen, boolean needsState, String workspace) {
        address = "luma://open/" + screen;
        this.needsState = needsState;
        this.workspace = workspace;
    }

    static ScreenLink parse(String raw) {
        // Compare the complete original string before any URI decoding or normalization.
        for (ScreenLink screen : values()) if (screen.address.equals(raw)) return screen;
        return null;
    }
}
