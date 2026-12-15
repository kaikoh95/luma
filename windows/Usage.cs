namespace Luma;

sealed partial class MainWindow {
    string UsageStamp() {
        var report = state?.Metrics;
        return report == null ? "" : $"{hub?.ChatId}|{report.Total}|" +
            string.Join('|',state?.ChatSessions?.Select(t => $"{t.ChatId}/{t.State}") ?? []) + "|" + string.Join('|',
            report.Sessions.Select(row => $"{row.Id}/{row.Here}/{row.UpdatedAt.UtcTicks}"));
    }

    void RenderUsage(int width) {
        if (state?.Metrics is not UsageReport report || hub == null) {
            LabelFor(Card(width,80),"This coordinator isn’t reporting usage yet.",20,15,width-40,50,11,false,Muted);
            return;
        }
        var current = report.Current(hub.ChatId);
        var here = SummaryCard(width,"This chat",current ?? UsageTotals.Empty,true);
        Btn(here,"New chat",width-152,16,132,39,async () => await ChooseChat(),true);
        LabelFor(Card(width,83),"≈ marks estimated token counts. Partial totals have missing reports. External costs use configured rates and may differ from the provider’s bill.",
            20,8,width-40,67,10,false,Muted);
        SummaryCard(width,"Account total",report.Total,false);
        if (report.Sessions.Length == 0) return;
        LabelFor(Card(width,56),"Recent sessions",20,8,width-40,40,13,true);
        foreach (var row in report.Sessions.OrderByDescending(item => item.UpdatedAt)) {
            string title = row.IsCurrent(hub.ChatId) ? "This chat" : row.Category + "  ·  " + row.Id[..Math.Min(row.Id.Length,6)];
            string device = row.Here switch { true => "  ·  This PC", false => "  ·  Another device", _ => "" };
            var detail = Card(width,row.Ms > 0 || row.Failed > 0 ? 166 : 138);
            var chat = row.Here == true && Guid.TryParse(row.Id,out var id) ? state.Latest(id) : null;
            if (chat != null)
                Btn(detail,chat.Active ? "Resume" : "Open chat",width-141,6,123,35,async () => await ChooseChat(chat.ChatId));
            LabelFor(detail,$"{title}{device}  ·  {row.UpdatedAt.LocalDateTime:g}",20,8,width-(chat == null ? 40 : 168),29,10,true);
            LabelFor(detail,$"{row.TokenLabel}  ·  {row.Input:N0} in  ·  {row.Output:N0} out",20,37,width-40,29,10,true,Teal);
            LabelFor(detail,Counts(row),20,67,width-40,30,10,false,Muted);
            LabelFor(detail,Reports(row),20,96,width-40,25,10,false,Muted);
            if (row.Ms > 0 || row.Failed > 0)
                LabelFor(detail,Timing(row),20,121,width-40,29,10,false,Muted);
        }
    }

    static string Counts(UsageTotals usage) =>
        $"Requests  {usage.Requests:N0}   ·   Calls  {usage.Calls:N0}   ·   Cost  {usage.Amount}";

    static string Reports(UsageTotals usage) =>
        $"Calls with measured tokens  {usage.Measured:N0}   ·   Missing token reports  {usage.MissingUsage:N0}";

    static string Timing(UsageTotals usage) =>
        $"Time in model calls  {usage.Ms:N0} ms     ·     Failed calls  {usage.Failed:N0}";

    Surface SummaryCard(int width, string title, UsageTotals usage, bool current) {
        var card = Card(width,usage.Ms > 0 || usage.Failed > 0 ? 205 : 178);
        if (current) card.BackColor = Mist;
        LabelFor(card,title,20,10,width-181,32,12,true);
        LabelFor(card,usage.TokenLabel,20,43,width-181,37,15,true,Teal);
        LabelFor(card,$"Input  {usage.Input:N0}     ·     Output  {usage.Output:N0}",20,81,width-40,26,10,false,Muted);
        LabelFor(card,Counts(usage),20,108,width-40,27,10,true);
        LabelFor(card,Reports(usage),20,136,width-40,27,10,false,Muted);
        if (usage.Ms > 0 || usage.Failed > 0)
            LabelFor(card,Timing(usage),20,163,width-40,27,10,false,Muted);
        return card;
    }
}
