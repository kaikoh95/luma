package app.luma;

/** Describes only built-in Luma handoffs. No app inventory or permission prompts. */
final class AccessGuide {
    static final String AI = "Chats use your coordinator’s provider. When Gemini Nano is available, the owner can also send text tasks to this phone. No Luma subscription is required. Your provider’s rates and limits apply.\n\nOn the coordinator, open Settings → Luma intelligence → Scan this computer.";

    static String model(PhoneAI.State state) {
        switch (state) {
            case AVAILABLE: return "Gemini Nano is ready. Select this phone and type “Ask device AI” followed by your question. Keep Luma open while it answers. Only the owner can use this feature.";
            case DOWNLOADABLE: return "This phone supports Gemini Nano. Download it through Android AICore to run text tasks on this phone. Use Wi-Fi and check that you have enough storage first.";
            case DOWNLOADING: return "Android AICore is downloading Gemini Nano. Check again when it finishes.";
            case OMITTED: return "This build uses your coordinator’s provider. Install the ML Kit build of Luma to check this phone for Gemini Nano.";
            default: return "Gemini Nano is unavailable. On a supported phone, update Android and AICore through Google Play, connect to Wi-Fi and check again. You can still use your coordinator’s provider.";
        }
    }

    static String describe(boolean cloud, boolean timers, boolean maps, boolean web) {
        String text = "Your account can save notes and replace clipboard text while Luma is open. You review requests from other accounts.\n\n"
                + "Available apps\n"
                + (timers ? "Timers open Clock. Check Clock to confirm." : "No timer app found. Set a timer manually.") + "\n"
                + (maps ? "A maps app handles place searches." : "Maps unavailable. Use a web search instead.") + "\n"
                + (web ? "Your browser handles HTTPS links." : "No browser found. Open links on another device.") + "\n\n"
                + "Optional access\n"
                + "Open Clipboard and choose Enable on this phone to share history. Sync copied text and Sync copied images and files are separate choices while Luma has focus."
                + (cloud ? " Update older coordinators for file support over Luma sync." : "")
                + " Task previews show only the Luma task card. Sharing an app or your screen requires Android approval each time."
                + " Add a widget only if you want a home screen shortcut.\n\n";
        return text + AI;
    }

    static String failure(String action) {
        switch (action) {
            case "ask_ai": return "Gemini Nano couldn’t answer on this phone. Try your coordinator’s provider.";
            case "timer": return "Couldn’t open a timer. Check Clock, then set one manually if needed.";
            case "maps": return "Couldn’t open a maps app. Try a browser search instead.";
            case "open_url": return "Couldn’t open the link. Check your default browser or choose another device.";
            case "clipboard": return "Android couldn’t copy the text. Open Luma and copy it manually.";
            case "note": return "Couldn’t save this note. Check available storage on your phone.";
            default: return "This phone could not complete the action.";
        }
    }
}
