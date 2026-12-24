namespace Luma;

enum ScreenPage { Home, Goals, Schedules, Clipboard, Notes, Accounts, Settings, Pair, Usage, Chats, Account }

static class ScreenLinks {
    // The sidebar, from the top.
    public static readonly IReadOnlyList<ScreenPage> Sidebar = [
        ScreenPage.Chats, ScreenPage.Notes, ScreenPage.Goals, ScreenPage.Schedules, ScreenPage.Clipboard,
        ScreenPage.Home, ScreenPage.Usage, ScreenPage.Accounts, ScreenPage.Settings
    ];
    // The numbers of the web sidebar. An empty place is a page that this app does not have.
    public static readonly IReadOnlyList<ScreenPage?> Numbered = [
        ScreenPage.Chats, null, ScreenPage.Notes, ScreenPage.Goals, ScreenPage.Schedules, null,
        ScreenPage.Clipboard, null, ScreenPage.Accounts
    ];
    public static ScreenPage? Shortcut(int digit) =>
        digit >= 1 && digit <= Numbered.Count ? Numbered[digit-1] : null;
    public static int? Digit(ScreenPage page) {
        for (int i=0; i<Numbered.Count; i++) if (Numbered[i]==page) return i+1;
        return null;
    }

    // Match the original argument exactly. URI normalization must not allow parameters or extra paths.
    public static ScreenPage? Parse(string[] args) => args is ["--open", var link] ? link switch {
        "luma://open/home" => ScreenPage.Home,
        "luma://open/chats" => ScreenPage.Chats,
        "luma://open/goals" => ScreenPage.Goals,
        "luma://open/schedules" => ScreenPage.Schedules,
        "luma://open/clipboard" => ScreenPage.Clipboard,
        "luma://open/notes" => ScreenPage.Notes,
        "luma://open/account" or "luma://open/settings/account" => ScreenPage.Account,
        "luma://open/devices" or "luma://open/accounts" or "luma://open/pool" or
        "luma://open/constellation" or "luma://open/settings/constellation" or
        "luma://open/settings/machine-pool" or "luma://open/settings/accounts" => ScreenPage.Accounts,
        "luma://open/settings" => ScreenPage.Settings,
        "luma://open/pair" => ScreenPage.Pair,
        "luma://open/usage" => ScreenPage.Usage,
        _ => null
    } : null;

    public static string Command(string executable) {
        if (string.IsNullOrWhiteSpace(executable) || executable.IndexOfAny(['"','%','\n','\r','\0']) >= 0)
            throw new ArgumentException("Choose a standard installation folder.");
        return $"\"{executable}\" --open \"%1\"";
    }

    public const string Description = "URL:Luma screen links";
    public const string Marker = "Luma.Windows.Navigation.v1";

    public static bool Owns(string executable, object? description, object? protocol, object? marker, object? command) =>
        description is Description && protocol is "" && marker is Marker && command is string value &&
        value.Equals(Command(executable), StringComparison.OrdinalIgnoreCase);
}
