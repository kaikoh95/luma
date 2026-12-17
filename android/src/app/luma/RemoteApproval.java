package app.luma;

/** Explicitly approved placement choices remain limited to notes and timers. */
final class RemoteApproval {
    static boolean allowed(boolean enabled, String owner, String sender, String action,
                           String value, Object approvedUntil, long now) {
        return allowed(enabled, false, owner, sender, action, value, approvedUntil, now);
    }

    static boolean allowed(boolean enabled, boolean accountRun, String owner, String sender,
                           String action, String value, Object approvedUntil, long now) {
        if (!(enabled || accountRun) || owner.isEmpty() || !owner.equals(sender)) return false;
        if (!(approvedUntil instanceof Long) || (Long)approvedUntil <= now || (Long)approvedUntil > now + 90000) return false;
        if (value.trim().isEmpty() || value.length() > 1800) return false;
        if (accountRun) {
            if ("ask_ai".equals(action)) return PhoneAI.allowed(owner, sender, value);
            if ("maps".equals(action) || "clipboard".equals(action)) return true;
            if ("open_url".equals(action)) {
                try { Pairing.https(value); return true; }
                catch (Exception invalid) { return false; }
            }
        }
        if ("note".equals(action)) return true;
        if (!"timer".equals(action) || !value.matches("[0-9]{1,5}")) return false;
        int seconds = Integer.parseInt(value);
        return seconds >= 1 && seconds <= 86400;
    }
}
