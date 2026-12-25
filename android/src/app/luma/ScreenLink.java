package app.luma;

/** Navigation links have an exact spelling, with no arguments or side effects. */
enum ScreenLink {
    WORKSPACE("workspace", ""), CHATS("chats", "/chats"), NOTES("notes", "/notes"),
    WORKFLOWS("workflows", "/workflows"), REMOTES("remotes", "/remotes/desktops"),
    BROWSERS("remotes/browsers", "/remotes/desktops"), DESKTOPS("remotes/desktops", "/remotes/desktops"),
    CONSTELLATION("constellation", "/constellation"), ACCOUNT("account", "/account"),
    WORKSPACE_CHAT("chat"), WORKSPACE_CHATS("chats"), WORKSPACE_REMOTES("workspace/remotes", "/remotes/desktops"),
    WORKSPACE_BROWSERS("workspace/remotes/browsers", "/remotes/desktops"), WORKSPACE_DESKTOPS("remotes/desktops"),
    WORKSPACE_BEAMS("workspace/remotes/beams", "/remotes/desktops"),
    WORKSPACE_NOTES("notes"), WORKSPACE_NEW_NOTE("notes/new"), WORKSPACE_GOALS("goals"),
    WORKSPACE_SCHEDULES("schedules"), WORKSPACE_WORKFLOWS("workflows"), WORKSPACE_CLIPBOARD("clipboard"),
    WORKSPACE_UNIVERSES("universes"), WORKSPACE_ADVANCED("advanced"), WORKSPACE_USAGE("usage"), WORKSPACE_SETTINGS("settings"),
    WORKSPACE_ACCOUNT("account"), WORKSPACE_CONSTELLATION("constellation"),
    WORKSPACE_HISTORY("history"), WORKSPACE_INSTALL("install"),
    HOME("home", false), GOALS("goals", true), CLIPBOARD("clipboard", true),
    SCHEDULES("schedules", true), SETTINGS("settings", false), USAGE("usage", true), PAIR("pair", false);

    private final String address;
    final boolean needsState;
    final String workspace;

    ScreenLink(String screen, boolean needsState) {
        this(screen, needsState, null);
    }

    ScreenLink(String page) {
        this("workspace/" + page, "/" + page);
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

    static String universeNode(String raw) {
        String prefix = "luma://open/workspace/universes/";
        if (raw == null || !raw.startsWith(prefix)) return null;
        String node = raw.substring(prefix.length());
        if (!node.equals("system") && !node.equals("intelligence") &&
                !node.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) return null;
        return WorkspacePolicy.HOME + "/universes/" + node;
    }
}
