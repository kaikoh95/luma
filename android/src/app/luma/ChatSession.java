package app.luma;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** Local chat identity and display formatting. Counts always come from the hub. */
final class ChatSession {
    private ChatSession() { }

    static boolean valid(String id) {
        return id != null && id.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}");
    }

    static String restore(String saved) {
        return valid(saved) ? saved : UUID.randomUUID().toString();
    }

    static boolean active(String phase) {
        return "queued".equals(phase) || "running".equals(phase) || "waiting".equals(phase);
    }

    static Map<String,Object> ask(String text, String target, String chat, String turn, String previous) {
        if (!valid(chat)) throw new IllegalArgumentException();
        Map<String,Object> data = new LinkedHashMap<>();
        data.put("text", text);
        data.put("target", target);
        data.put("chatId", chat);
        data.put("advise", true);
        if (turn == null && previous == null) return data; // Legacy coordinator.
        if (!valid(turn) || (previous != null && (!valid(previous) || previous.equals(turn))))
            throw new IllegalArgumentException();
        data.put("turnId", turn);
        data.put("background", true);
        data.put("steer", previous != null);
        if (previous != null) data.put("previousTurnId", previous);
        return data;
    }

    static Map<String,Object> task(String chat, String turn, boolean stop) {
        if (!valid(chat) || !valid(turn)) throw new IllegalArgumentException();
        Map<String,Object> data = new LinkedHashMap<>();
        data.put("op", stop ? "stop" : "status");
        data.put("chatId", chat);
        data.put("turnId", turn);
        return data;
    }

    static String agentDraft(String current) {
        return current.trim().regionMatches(true, 0, "Agent:", 0, 6) ? current : "Agent: " + current;
    }

    static String agentName(String name) {
        if (name == null || !name.matches("[\\p{L}\\p{N} .·_:@+-]{1,150}") || name.trim().isEmpty())
            return "Selected model";
        return name.trim();
    }

    static String agentLabel(String name, boolean external) {
        return "Agent: " + agentName(name) + (external
                ? " · External AI\nTask data may go to this provider and incur charges."
                : " · On coordinator");
    }

    static String count(long value) {
        return NumberFormat.getIntegerInstance().format(Math.max(0, value));
    }

    static String dollars(double value) {
        if (!Double.isFinite(value) || value < 0) return "Unavailable";
        if (value > 0 && value < 0.01) return "< $0.01";
        return "$" + BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP).toPlainString();
    }

    static String cost(double value, long unpriced, long external) {
        if (unpriced > 0 && value == 0) return "Unknown";
        return (external > 0 ? "Est. " : "") + dollars(value) + (unpriced > 0 ? " + unknown" : "");
    }

    static String tokenLabel(long total, long calls, long measured, long missing, long unavailable) {
        if (missing > 0 && total == 0) return "Tokens unavailable";
        return (measured + missing < calls + unavailable ? "≈ " : "") + count(total) +
                " tokens" + (missing > 0 ? " · partial" : "");
    }

    // Display known provider families only. Never echo a custom URL or arbitrary model path.
    static String providerLabel(String provider, String model, boolean enabled, boolean local) {
        if (!enabled || "commands".equals(provider)) return "Built-in commands · AI off";
        String title;
        switch (provider) {
            case "apple": title = "Apple Intelligence"; break;
            case "ollama": title = "Ollama"; break;
            case "ollama-custom": title = "Custom Ollama"; break;
            case "openai": title = "OpenAI"; break;
            case "anthropic": title = "Claude"; break;
            case "gemini": title = "Gemini"; break;
            case "xai": title = "Grok"; break;
            default: title = "AI provider";
        }
        if (provider.matches("openai|anthropic|gemini|xai") &&
                model.matches("(?:gpt|o1|o3|o4|gemini|claude|grok)-[0-9a-z-]{1,28}(?:\\.[0-9a-z-]{1,10})?"))
            title += " · " + model;
        return local ? "On coordinator · " + title :
                "External AI · " + title + "\nPrompts may go to this provider and incur charges.";
    }

    static String stamp(String iso) {
        try {
            return Instant.parse(iso).atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("MMM d · HH:mm", Locale.getDefault()));
        } catch (RuntimeException invalid) { return ""; }
    }
}
