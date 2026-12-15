package app.luma;

/** Navigation links have an exact spelling, with no arguments or side effects. */
enum ScreenLink {
    HOME("home", false), GOALS("goals", true), CLIPBOARD("clipboard", true),
    SCHEDULES("schedules", true), SETTINGS("settings", false), USAGE("usage", true), PAIR("pair", false);

    private final String address;
    final boolean needsState;

    ScreenLink(String screen, boolean needsState) {
        address = "luma://open/" + screen;
        this.needsState = needsState;
    }

    static ScreenLink parse(String raw) {
        // Compare the complete original string before any URI decoding or normalization.
        for (ScreenLink screen : values()) if (screen.address.equals(raw)) return screen;
        return null;
    }
}
