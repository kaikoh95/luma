package app.luma;

import java.text.Normalizer;
import java.util.regex.Pattern;

/** Conservative foreground defaults. The explicit editor remains available for a rejected clip. */
final class CopyPolicy {
    private static final Pattern PRIVATE = Pattern.compile(
            "(?i)\\b(?:pass(?:word|phrase|code)|passwd|otp|pin|verification|2fa|mfa|auth(?:entication|orization)?|"
            + "one[- ]?time|secret|credential|bearer|recovery|private[-_ ]?key|api[-_ ]?key|token|cookie|sessionid)\\b"
            + "|(?:\\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)\\S{8,})"
            + "|\\b[0-9]{4,8}\\b|(?:[0-9][ -]?){12,19}|\\b[\\w-]{32,}"
            + "|luma:|/#join=|(?:https?://|www\\.)\\S*[?#@]|[?&](?:code|key|sig|token|password)="
            + "|[\\w.+-]+:[^\\s]+@");
    private CopyPolicy() {}

    static boolean fresh(long timestamp, long since, long now) {
        return since > 0 && timestamp > since && timestamp <= now && now - timestamp <= 3600000L;
    }

    static boolean content(String scheme, String authority, String path, String query, String fragment) {
        return "content".equals(scheme) && authority != null && authority.matches("[a-zA-Z0-9_.-]{1,255}")
                && !authority.toLowerCase(java.util.Locale.ROOT).startsWith("app.luma")
                && path != null && path.length() > 1 && path.length() <= 2048 && !path.contains("..")
                && !path.matches("(?s).*\\p{C}.*") && query == null && fragment == null;
    }

    static boolean file(String name) {
        return name != null && !name.equals("attachment") && !name.matches("(?i).*(?:password|passcode|secret|"
                + "private.key|credential|recovery.code|id_rsa|id_ed25519|auth.token|\\.(?:p12|pfx|pem|key|jks|kdbx|env)$).*");
    }

    static boolean eligible(String text) {
        if (text == null || text.length() > 1800 || text.trim().isEmpty()) return false;
        String value = Normalizer.normalize(text, Normalizer.Form.NFKC);
        if (PRIVATE.matcher(value).find() || value.trim().matches("[0-9 .-]{4,}|[A-Z0-9]{4,10}")) return false;
        if (value.matches("\\S{6,}") && value.matches(".*[A-Za-z].*") && value.matches(".*[0-9].*")
                && !value.matches("https?://[^?#@]+")) return false;
        for (int i = 0; i < value.length(); ++i) {
            char c = value.charAt(i);
            if (Character.isISOControl(c) && c != '\r' && c != '\n' && c != '\t') return false;
            if (Character.getType(c) == Character.FORMAT) return false;
        }
        return true;
    }
}
