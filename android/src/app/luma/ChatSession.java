package app.luma;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.UUID;

/** Local chat identity and display formatting. Counts always come from the hub. */
final class ChatSession {
    private ChatSession() { }

    static String restore(String saved) {
        if (saved != null && saved.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"))
            return saved;
        return UUID.randomUUID().toString();
    }

    static String count(long value) {
        return NumberFormat.getIntegerInstance().format(Math.max(0, value));
    }

    static String dollars(double value) {
        if (!Double.isFinite(value) || value < 0) return "Unavailable";
        if (value > 0 && value < 0.01) return "< $0.01";
        return "$" + BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP).toPlainString();
    }

    static String stamp(String iso) {
        try {
            return Instant.parse(iso).atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("MMM d · HH:mm", Locale.getDefault()));
        } catch (RuntimeException invalid) { return ""; }
    }
}
