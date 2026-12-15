package app.luma;

import static app.luma.ChatSession.count;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.Locale;
import java.util.function.Function;

/** Display-only receipt for one Agent turn. Never infer usage from chat totals. */
final class AgentUsage {
    final String title, summary, details;

    private AgentUsage(String title, String summary, String details) {
        this.title = title;
        this.summary = summary;
        this.details = details;
    }

    private static long number(Object value, long fallback) {
        if (!(value instanceof Number)) return fallback;
        double n = ((Number) value).doubleValue();
        return n >= 0 && n <= 9007199254740991L && n == (long) n ? (long) n : fallback;
    }

    private static String units(long n, String unit) {
        return count(n) + " " + unit + (n == 1 ? "" : "s");
    }

    static String duration(long ms) {
        if (ms < 1000) return count(ms) + " ms";
        if (ms < 60000) return String.format(Locale.getDefault(), "%.1f s", ms / 1000d);
        return count(ms / 60000) + " min " + count(ms % 60000 / 1000) + " s";
    }

    private static String dollars(double cost, int digits) {
        NumberFormat usd = NumberFormat.getCurrencyInstance(Locale.US);
        usd.setMaximumFractionDigits(digits);
        usd.setRoundingMode(RoundingMode.HALF_UP);
        return usd.format(BigDecimal.valueOf(cost));
    }

    static AgentUsage from(Function<String, Object> usage, String phase, long rounds, boolean auto, int limit) {
        return from(usage, phase, rounds, auto, limit, false);
    }

    static AgentUsage from(Function<String, Object> usage, String phase, long rounds, boolean auto, int limit, boolean modelLed) {
        long calls = number(usage.apply("calls"), -1);
        if (calls < 0) return null; // No run counters on older coordinators.
        boolean live = ChatSession.active(phase);
        boolean interrupted = "stopped".equals(phase) || "failed".equals(phase);
        boolean unconfirmed = calls == 0 && (live || interrupted);
        long input = number(usage.apply("input"), 0), output = number(usage.apply("output"), 0);
        long cached = number(usage.apply("cached"), 0), writes = number(usage.apply("cacheWrite"), 0);
        long external = number(usage.apply("external"), 0), failed = number(usage.apply("failed"), 0);
        long reported = number(usage.apply("measured"), 0), missing = number(usage.apply("missingUsage"), 0);
        long unpriced = number(usage.apply("unpriced"), 0), ms = number(usage.apply("ms"), 0);
        long unavailable = number(usage.apply("unavailable"), 0);
        long estimated = Math.max(0, calls + unavailable - reported - missing);
        long total = input + output;
        boolean unknown = (missing > 0 || unconfirmed) && total == 0;
        String tokens = unknown ? "Tokens unknown" : (estimated > 0 ? "≈ " : "") + units(total, "token")
                + (missing > 0 ? " + unknown" : "");

        Object amount = usage.apply("cost");
        double cost = amount instanceof Number ? ((Number) amount).doubleValue() : Double.NaN;
        boolean priced = Double.isFinite(cost) && (cost > 0 || (cost == 0 && unpriced == 0 && !unconfirmed));
        String shortCost = !priced ? "Cost unknown" : (cost > 0 && cost < 1e-6 ? "Under $0.000001" :
                (external > 0 ? "≈ " : "") + dollars(cost, 6)) + (unpriced > 0 ? " + unknown" : "");
        String price = !priced ? "Unknown" : cost > 0 && cost < 1e-12 ? "Under $0.000000000001" : dollars(cost, 12);

        boolean empty = calls == 0 && missing == 0 && failed == 0 && unavailable == 0;
        String title = (live ? "Usage so far" : "Run usage") + (calls == 0 ? "" : " · " + units(calls, "call"));
        String summary = tokens + " · " + shortCost + " · " + duration(ms) + " model time";
        if (calls == 0 && interrupted) summary = "No completed calls recorded" + (empty ? "" : "\n" + summary);
        else if (empty) summary = live ? "No completed calls yet" : "No model calls";
        StringBuilder details = new StringBuilder("Model calls · ").append(count(calls))
                .append("\nExternal attempts · ").append(count(external))
                .append("\nFailed attempts · ").append(count(failed));
        if (unavailable > 0) details.append("\nUnavailable · ").append(count(unavailable)).append(" (excluded from model calls)");
        details.append("\nModel time · ").append(count(ms)).append(" ms")
                .append("\n\nInput tokens · ").append(unknown ? "Unknown" : count(input))
                .append("\nOutput tokens · ").append(unknown ? "Unknown" : count(output))
                .append("\nCached input tokens · ").append(count(cached))
                .append("\nCache write tokens · ").append(count(writes))
                .append("\n").append(priced && unpriced > 0 ? "Subtotal" : "API cost").append(" · USD ").append(price);
        if (rounds > 0) {
            details.append("\n\n").append(units(rounds, "planning round"));
            if (modelLed) details.append(" · Model-led");
            else if (auto) details.append(" · Auto");
            else if (limit >= 2 && limit <= 20) details.append(" · Up to ").append(units(limit, "step"));
        }
        ArrayList<String> sources = new ArrayList<>();
        if (reported > 0) sources.add(count(reported) + " reported");
        if (estimated > 0) sources.add(count(estimated) + " estimated");
        if (missing > 0) sources.add(count(missing) + " missing");
        if (!sources.isEmpty()) details.append("\n\nToken counts by call · ").append(String.join(" · ", sources));
        if (missing > 0 && !unknown) details.append("\nToken totals are partial.");
        if (cached > 0 || writes > 0) details.append("\nInput includes cache reads and writes.");
        if (unpriced > 0) details.append("\nCost unknown for ").append(units(unpriced, "external attempt")).append(".");
        if (external > 0 && priced) details.append("\nExternal costs are estimates. Your provider’s bill may differ.");
        return new AgentUsage(title, summary, details.toString());
    }
}
