package app.luma;

/** Describes only built-in Luma handoffs. No app inventory or permission prompts. */
final class AccessGuide {
    static final String AI = "For optional AI, open Settings → Agent settings → Scan this computer on the coordinator.";

    static String describe(boolean cloud, boolean timers, boolean maps, boolean web) {
        String text = "Your account can save notes and replace clipboard text while Luma is open. You review requests from other accounts.\n\n"
                + "Available apps\n"
                + (timers ? "Timers open Clock. Check Clock to confirm." : "No timer app found. Set a timer manually.") + "\n"
                + (maps ? "A maps app handles place searches." : "Maps unavailable. Use a web search instead.") + "\n"
                + (web ? "Your browser handles HTTPS links." : "No browser found. Open links on another device.") + "\n\n"
                + "Optional access\n"
                + (cloud ? "Shared history and attachments are unavailable with Luma sync."
                         : "On a direct connection, open Clipboard and choose Enable on this phone to share history. Pick individual files or photos, or cancel to skip.")
                + " Add a widget only if you want a home screen shortcut.\n\n";
        return text + AI;
    }

    static String failure(String action) {
        switch (action) {
            case "timer": return "Couldn’t open a timer. Check Clock, then set one manually if needed.";
            case "maps": return "Couldn’t open a maps app. Try a browser search instead.";
            case "open_url": return "Couldn’t open the link. Check your default browser or choose another device.";
            case "clipboard": return "Android couldn’t copy the text. Open Luma and copy it manually.";
            case "note": return "Couldn’t save this note. Check available storage on your phone.";
            default: return "This phone could not complete the action.";
        }
    }
}
