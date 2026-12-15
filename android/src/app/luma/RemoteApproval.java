package app.luma;

import java.nio.charset.StandardCharsets;

/** Remote approvals never extend the local note/timer allowlist. */
final class RemoteApproval {
    static boolean allowed(boolean enabled, String owner, String sender, String action,
                           String value, Object approvedUntil, long now) {
        if (!enabled || owner.isEmpty() || !owner.equals(sender)) return false;
        if (!(approvedUntil instanceof Long) || (Long)approvedUntil <= now) return false;
        if (value.trim().isEmpty() || value.getBytes(StandardCharsets.UTF_8).length > 16384) return false;
        if ("note".equals(action)) return true;
        if (!"timer".equals(action) || !value.matches("[0-9]{1,5}")) return false;
        int seconds = Integer.parseInt(value);
        return seconds >= 1 && seconds <= 86400;
    }
}
