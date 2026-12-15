package app.luma;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Host-JVM snapshots of coordinator counters, with no Android or network dependencies. */
public final class AgentUsageTest {
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    private static void has(String value, String... labels) {
        for (String label : labels)
            if (!value.contains(label)) throw new AssertionError("Missing " + label + " in " + value);
    }

    public static void main(String[] args) {
        Locale.setDefault(Locale.US);
        Map<String, Object> fields = new HashMap<>();
        check(AgentUsage.from(fields::get, "complete", 0, false, 8) == null);
        for (Object invalid : new Object[]{"1", -1, 1.2, Double.NaN, Long.MAX_VALUE}) {
            fields.put("calls", invalid);
            check(AgentUsage.from(fields::get, "complete", 0, false, 8) == null);
        }
        fields.put("calls", 0);
        fields.put("cost", 0);
        check(AgentUsage.from(fields::get, "running", 0, false, 8).summary.equals("No completed calls yet"));
        check(AgentUsage.from(fields::get, "complete", 0, false, 8).summary.equals("No model calls"));
        for (String phase : new String[]{"queued", "running", "waiting", "failed", "stopped"}) {
            AgentUsage empty = AgentUsage.from(fields::get, phase, 0, false, 8);
            check(empty.summary.equals(ChatSession.active(phase) ? "No completed calls yet" : "No completed calls recorded"));
            has(empty.details, "API cost · USD Unknown", "Input tokens · Unknown");
            check(!empty.details.contains("$0.00") && !empty.details.contains("Unavailable ·"));
        }

        fields.put("calls", 1);
        fields.put("measured", 1);
        fields.put("input", 1);
        fields.put("ms", 950);
        AgentUsage exact = AgentUsage.from(fields::get, "running", 1, false, 2);
        check(exact.title.equals("Usage so far · 1 call"));
        check(exact.summary.equals("1 token · $0.00 · 950 ms model time"));
        has(exact.details, "Input tokens · 1", "Output tokens · 0", "API cost · USD $0.00",
                "1 planning round · Up to 2 steps", "Token counts by call · 1 reported");

        fields.put("calls", 3);
        fields.put("input", 1100);
        fields.put("output", 80);
        fields.put("cached", 100);
        fields.put("cacheWrite", 65);
        fields.put("external", 2);
        fields.put("missingUsage", 1);
        fields.put("unpriced", 1);
        fields.put("failed", 1);
        fields.put("ms", 65337);
        fields.put("cost", 0.000456789123);
        AgentUsage partial = AgentUsage.from(fields::get, "complete", 4, true, 8);
        check(partial.title.equals("Run usage · 3 calls"));
        has(partial.summary, "≈ 1,180 tokens + unknown", "≈ $0.000457 + unknown", "1 min 5 s model time");
        has(partial.details, "Model calls · 3", "External attempts · 2", "Failed attempts · 1", "Model time · 65,337 ms",
                "Cached input tokens · 100", "Cache write tokens · 65", "Input includes cache reads and writes.",
                "Subtotal · USD $0.000456789123", "4 planning rounds · Auto", "1 reported · 1 estimated · 1 missing",
                "Token totals are partial.", "Cost unknown for 1 external attempt.", "External costs are estimates.");

        fields.clear();
        fields.put("calls", 0);
        fields.put("unavailable", 1);
        fields.put("missingUsage", 1);
        fields.put("failed", 1);
        fields.put("external", 1);
        fields.put("unpriced", 1);
        fields.put("cost", 0);
        fields.put("ms", 1190);
        AgentUsage failed = AgentUsage.from(fields::get, "failed", 1, false, 0);
        has(failed.summary, "No completed calls recorded", "Tokens unknown", "Cost unknown", "1.2 s model time");
        has(failed.details, "Model calls · 0", "External attempts · 1", "Failed attempts · 1",
                "Unavailable · 1 (excluded from model calls)");
        has(failed.details, "API cost · USD Unknown", "Input tokens · Unknown", "Output tokens · Unknown",
                "Token counts by call · 1 missing");
        check(!failed.details.contains("Up to"));
        AgentUsage modelLed = AgentUsage.from(fields::get, "complete", 73, true, 0, true);
        has(modelLed.details, "73 planning rounds · Model-led");
        check(!modelLed.details.contains("Up to"));
        check(!failed.details.contains("estimated") && !failed.summary.contains("$0"));
        fields.put("cost", 0.0001);
        fields.put("unpriced", 0);
        has(AgentUsage.from(fields::get, "stopped", 0, false, 8).details, "API cost · USD $0.0001");

        fields.put("calls", 1);
        fields.put("output", 10);
        fields.put("cost", 0.00000009);
        AgentUsage tiny = AgentUsage.from(fields::get, "complete", 0, false, 8);
        has(tiny.summary, "≈ 10 tokens + unknown", "Under $0.000001");
        has(tiny.details, "API cost · USD $0.00000009", "1 estimated · 1 missing");
        fields.put("cost", 1e-14);
        has(AgentUsage.from(fields::get, "complete", 0, false, 8).details, "Under $0.000000000001");
        for (Object invalid : new Object[]{null, -1, "0.04", Double.POSITIVE_INFINITY}) {
            fields.put("cost", invalid);
            has(AgentUsage.from(fields::get, "complete", 0, false, 8).summary, "Cost unknown");
        }
        check(exact.summary.equals("1 token · $0.00 · 950 ms model time"));
        System.out.println("PASS  Per-turn Agent usage, partial and unknown reports, cache, time and USD precision.");
    }
}
