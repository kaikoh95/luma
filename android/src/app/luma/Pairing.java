package app.luma;

import java.net.URI;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.Map;

/** Validate the whole invitation before any network access. */
final class Pairing {
    static final String CLOUD = "https://luma.kaikoh.io";
    final String origin, pin, code;
    boolean cloud() { return CLOUD.equals(origin); }

    private Pairing(String origin, String pin, String code) {
        this.origin = origin;
        this.pin = pin;
        this.code = code;
    }

    static Pairing parse(String invite) throws Exception {
        if (invite.length() > 2048) throw new IllegalArgumentException();
        URI deepLink = new URI(invite.trim());
        if (!"luma".equals(deepLink.getScheme()) || !"pair".equals(deepLink.getRawAuthority())
                || deepLink.getRawFragment() != null || !deepLink.getRawPath().isEmpty()
                || deepLink.getRawQuery() == null) throw new IllegalArgumentException();

        Map<String, String> values = new HashMap<>();
        for (String field : deepLink.getRawQuery().split("&", -1)) {
            String[] parts = field.split("=", 2);
            if (parts.length != 2 || values.put(parts[0], URLDecoder.decode(parts[1], "UTF-8")) != null)
                throw new IllegalArgumentException();
        }
        String origin = values.get("url"), pin = values.get("pin"), code = values.get("code");
        if (origin == null || pin == null || code == null || !pin.matches("[a-f0-9]{64}")
                || !code.matches("[A-Za-z0-9_-]{1,256}")) throw new IllegalArgumentException();

        if (CLOUD.equals(origin)) {
            if (values.size() != 3 || code.length() != 43) throw new IllegalArgumentException();
            return new Pairing(origin, pin, code);
        }
        URI hub = https(origin);
        if (!supportedHost(hub.getHost()) || hub.getRawQuery() != null || hub.getRawFragment() != null ||
                !(hub.getRawPath().isEmpty() || hub.getRawPath().equals("/")))
            throw new IllegalArgumentException();
        return new Pairing("https://" + hub.getRawAuthority(), pin, code);
    }

    // A pairing saved under a retired portal must never fall back to LAN transport.
    static boolean supportedOrigin(String origin) {
        if (CLOUD.equals(origin)) return true;
        try {
            URI hub = https(origin);
            return supportedHost(hub.getHost()) && hub.getRawPath().isEmpty()
                    && hub.getRawQuery() == null && hub.getRawFragment() == null;
        } catch (Exception invalid) { return false; }
    }

    private static int[] ipv4(String host) {
        if (host == null) return null;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) return null;
            octets[i] = Integer.parseInt(parts[i]);
            if (octets[i] > 255) return null;
        }
        return octets;
    }

    static boolean isTailnet(String host) {
        int[] ip = ipv4(host);
        return ip != null && ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127;
    }

    private static boolean supportedHost(String host) {
        int[] ip = ipv4(host);
        return ip != null && (ip[0] == 10 || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31)
                || (ip[0] == 192 && ip[1] == 168) || isTailnet(host) || "127.0.0.1".equals(host));
    }

    static URI https(String value) throws Exception {
        URI uri = new URI(value);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null ||
                uri.getPort() == 0 || uri.getPort() > 65535 ||
                uri.getRawAuthority().contains("%") || uri.getRawAuthority().endsWith(":"))
            throw new IllegalArgumentException();
        return uri;
    }
}
