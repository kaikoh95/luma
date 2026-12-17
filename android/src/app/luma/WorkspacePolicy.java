package app.luma;

import java.net.URI;

/** Web navigation is separate from the native coordinator connection. */
final class WorkspacePolicy {
    static final String HOME = "https://luma.kaikoh.io/workspace";
    // Only this project's Passport authorization page may start a redirect in the tab.
    private static final String AUTH_HOST = "owvqsdeebjfzydywhjzo.supabase.co";
    enum Destination { IN_APP, BROWSER_LOGIN, EXTERNAL, BLOCK }

    static boolean workspace(String url) {
        if (destination(url) != Destination.IN_APP || !url.startsWith(HOME)) return false;
        String path = URI.create(url).getRawPath();
        return path.equals("/workspace") || path.startsWith("/workspace/");
    }

    static boolean export(String page, String url) {
        return workspace(page) && url != null &&
                url.matches("blob:https://luma\\.kaikoh\\.io/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}");
    }

    static String filename(String name) {
        name = name.trim();
        if (name.isEmpty() || name.length() > 140 || name.startsWith(".") ||
                name.matches("(?s).*[\\p{C}/\\\\:*?\"<>|].*")) return "Luma-file";
        return name;
    }

    static Destination destination(String address) {
        if (address == null) return Destination.BLOCK;
        try {
            URI uri = URI.create(address);
            String host = uri.getHost();
            if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null ||
                    !host.equalsIgnoreCase(uri.getRawAuthority())) return Destination.BLOCK;
            if (host.equalsIgnoreCase("luma.kaikoh.io") || host.equalsIgnoreCase("kaikoh.io"))
                return Destination.IN_APP;
            if (host.equalsIgnoreCase(AUTH_HOST) && "/auth/v1/oauth/authorize".equals(uri.getRawPath()))
                return Destination.IN_APP;
            if (host.equalsIgnoreCase("accounts.google.com") || host.endsWith(".supabase.co"))
                return Destination.BROWSER_LOGIN;
            return Destination.EXTERNAL;
        } catch (IllegalArgumentException malformed) {
            return Destination.BLOCK;
        }
    }

    private WorkspacePolicy() { }
}
