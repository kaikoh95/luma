package app.luma;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.Locale;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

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
        return ask(text, target, chat, turn, previous, false);
    }

    static Map<String,Object> ask(String text, String target, String chat, String turn, String previous, boolean agent) {
        if (!valid(chat)) throw new IllegalArgumentException();
        Map<String,Object> data = new LinkedHashMap<>();
        // The coordinator owns conversation context. Keep even a long run's
        // follow-up small, with just the new message and exact turn IDs.
        if (agent) {
            if (turn == null) throw new IllegalArgumentException();
            data.put("agent", true);
        }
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

    // A preview belongs to one claimed job. Never include the command or its result.
    static Map<String,Object> phoneFrame(String job, byte[] jpeg) {
        return preview(false, job, jpeg);
    }

    static Map<String,Object> phoneScreen(String request, byte[] jpeg) {
        return preview(true, request, jpeg);
    }

    private static Map<String,Object> preview(boolean screen, String job, byte[] jpeg) {
        if (!valid(job)) throw new IllegalArgumentException();
        Map<String,Object> data = new LinkedHashMap<>();
        data.put("op", screen ? "phoneScreen" : "phoneFrame");
        data.put(screen ? "id" : "jobId", job);
        if (screen) data.put("action", jpeg == null ? "stop" : "frame");
        else if (jpeg == null) data.put("stop", true);
        if (jpeg != null) {
            if (jpeg.length < 4 || jpeg.length > 15000 || jpeg[0] != (byte)0xff || jpeg[1] != (byte)0xd8
                    || jpeg[jpeg.length - 2] != (byte)0xff || jpeg[jpeg.length - 1] != (byte)0xd9)
                throw new IllegalArgumentException();
            if (screen) data.put("scope", "screen");
            data.put("image", Base64.getEncoder().encodeToString(jpeg));
        }
        return data;
    }

    static boolean pausable(String phase, Object allowed) {
        return Boolean.TRUE.equals(allowed) && ("queued".equals(phase) || "running".equals(phase));
    }

    static boolean resumable(String phase, Object allowed, Object paused) {
        return Boolean.TRUE.equals(allowed) && ("failed".equals(phase) || "complete".equals(phase)
                || ("stopped".equals(phase) && Boolean.TRUE.equals(paused)));
    }

    static Map<String,Object> pause(String chat, String turn) {
        Map<String,Object> data = task(chat, turn, false);
        data.put("op", "pause");
        return data;
    }

    // Only an explicitly submitted follow-up goes back. The coordinator owns
    // the original goal, verified work and replay protection for the prior turn.
    static Map<String,Object> resume(String chat, String prior, String target, String turn, String text, String revision) {
        if (!valid(prior) || prior.equals(turn) || text.trim().isEmpty() || emptyTask(text) ||
                text.length() > 1800 || text.contains("luma://pair") || target.isEmpty()) throw new IllegalArgumentException();
        Map<String,Object> data = ask(text, target, chat, turn, null, true);
        data.put("resumeTurnId", prior);
        if (revision != null && !revision.isEmpty()) data.put("agentRevision", revision);
        return data;
    }

    // Match the coordinator even for shared text with a leading nonbreaking space.
    private static final Pattern PREFIX = Pattern.compile("^[\\s\\p{Z}\\uFEFF]*Agent:[\\s\\p{Z}\\uFEFF]*", Pattern.CASE_INSENSITIVE);

    static boolean prefixed(CharSequence text) { return PREFIX.matcher(text).lookingAt(); }
    static boolean emptyTask(CharSequence text) { return PREFIX.matcher(text).matches(); }

    /** Keep only IDs and mode choices within one pairing. A poll can never
     * change a mode already chosen for the open composer. */
    static final class Modes {
        private final Map<String,Boolean> saved = new LinkedHashMap<>();
        private Boolean selected;

        Modes(String encoded) {
            for (String entry : encoded.split("\n")) {
                if (entry.length() != 38 || !valid(entry.substring(2))) continue;
                if (entry.startsWith("A ") || entry.startsWith("C "))
                    saved.put(entry.substring(2), entry.startsWith("A "));
            }
        }

        void open(String chat, boolean fresh, boolean hasDraft, boolean previousAgent, boolean startInAgent) {
            if (hasDraft && selected != null) return; // Moving a draft keeps the original intent.
            Boolean choice = saved.get(chat);
            selected = choice != null ? choice : fresh ? !hasDraft && startInAgent : previousAgent;
        }

        void restoreDraft(boolean agent) { selected = agent; }

        boolean agent(CharSequence text) { return Boolean.TRUE.equals(selected) || prefixed(text); }

        String choose(String chat, boolean agent) {
            if (!valid(chat)) throw new IllegalArgumentException();
            selected = agent;
            saved.remove(chat);
            saved.put(chat, agent);
            if (saved.size() > 128) saved.remove(saved.keySet().iterator().next());
            StringBuilder encoded = new StringBuilder();
            for (Map.Entry<String,Boolean> entry : saved.entrySet())
                encoded.append(entry.getValue() ? "A " : "C ").append(entry.getKey()).append('\n');
            return encoded.toString();
        }
    }

    static String agentName(String name) {
        if (name == null || !name.matches("[\\p{L}\\p{N} .·_:@+-]{1,150}") || name.trim().isEmpty())
            return "Selected model";
        return name.trim();
    }

    static String agentLabel(String name, boolean external) {
        return "Agent: " + agentName(name) + (external
                ? " · External AI\nYour coordinator sends task data to your provider. Your provider’s rates and limits apply."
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
