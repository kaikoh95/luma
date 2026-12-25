package app.luma;

import java.io.File;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/** Host-JVM navigation checks. No device, app launch or network access is needed. */
public final class ScreenLinkTest {
    private static void check(boolean ok) { if (!ok) throw new AssertionError("Unexpected screen link"); }

    private static Set<String> values(Element filter, String tag, String key) {
        Set<String> result = new HashSet<>();
        NodeList children = filter.getElementsByTagName(tag);
        for (int i = 0; i < children.getLength(); i++) {
            String value = ((Element)children.item(i)).getAttribute("android:" + key);
            if (!value.isEmpty()) result.add(value);
        }
        return result;
    }

    public static void main(String[] args) throws Exception {
        Set<String> paths = new HashSet<>(Arrays.asList("/home", "/goals", "/schedules",
                "/clipboard", "/pair", "/usage", "/settings", "/workspace", "/chats", "/notes",
                "/workflows", "/remotes", "/remotes/browsers", "/remotes/desktops", "/constellation", "/account"));
        for (String page : new String[]{"chat", "chats", "remotes", "remotes/browsers", "remotes/desktops", "remotes/beams",
                "notes", "notes/new", "goals", "schedules", "workflows", "clipboard", "universes", "advanced", "usage",
                "settings", "account", "constellation", "history", "install"})
            paths.add("/workspace/" + page);
        check(paths.size() == ScreenLink.values().length);
        for (String path : paths) {
            String url = "luma://open" + path;
            ScreenLink route = ScreenLink.parse(url);
            if (path.startsWith("/workspace/")) {
                String target = path.startsWith("/workspace/remotes") ? "/workspace/remotes/desktops" : path;
                check(("https://luma.kaikoh.io" + target).equals(route.workspace));
                check(WorkspacePolicy.workspace(route.workspace));
            } else {
                check(route == ScreenLink.valueOf(path.substring(path.lastIndexOf('/') + 1).toUpperCase(Locale.ROOT)));
            }
            if (route.workspace != null && !path.startsWith("/workspace/")) {
                String suffix = path.equals("/workspace") ? "" : path.startsWith("/remotes") ? "/remotes/desktops" : path;
                check(route.workspace.equals("https://luma.kaikoh.io/workspace" + suffix));
            }
            check(route.needsState == Arrays.asList("/goals", "/schedules", "/clipboard", "/usage").contains(path));
            for (String extra : new String[]{"/", "/run", "?", "?action=run", "#", "#pair", " ", "\n", "%00"})
                check(ScreenLink.parse(url + extra) == null);
            for (String prefix : new String[]{" luma://open", "LUMA://open", "luma://OPEN", "luma://open:80",
                    "luma://name@open", "https://open", "luma://open/..", "luma://pair"})
                check(ScreenLink.parse(prefix + path) == null);
            try {
                Pairing.parse(url);
                throw new AssertionError("A screen must never be used as an invitation");
            } catch (IllegalArgumentException expected) { }
        }
        for (String invalid : new String[]{null, "", "luma://pair?code=example", "luma://open", "luma://open/",
                "luma://open/%68ome", "luma://open/approve", "luma://open/ask", "luma://open/clipboard/paste",
                "luma://open/execute", "luma://open/Goals", "luma://open//home", "luma://open/workspace//notes",
                "luma://open/workspace/../goals", "luma://open/workspace/notes/1", "luma://open/workspace/%63hat",
                "luma://open/workspace/remotes%2Fbrowsers", "luma://open/workspace/https://example.test",
                "luma://open/workspace/clipboard/paste"})
            check(ScreenLink.parse(invalid) == null);
        String universe = "luma://open/workspace/universes/";
        for (String node : new String[]{"system", "intelligence", "00000000-0000-4000-8000-000000000101"}) {
            check((WorkspacePolicy.HOME + "/universes/" + node).equals(ScreenLink.universeNode(universe + node)));
            for (String suffix : new String[]{"/", "/run", "?action=run", "#", "%00"})
                check(ScreenLink.universeNode(universe + node + suffix) == null);
        }
        check(ScreenLink.universeNode(universe + "unknown") == null);
        check(ScreenLink.universeNode("luma://pair/workspace/universes/system") == null);

        // The OS should offer only these paths, with invitations in a separate filter.
        Element manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(new File("AndroidManifest.xml")).getDocumentElement();
        check(values(manifest, "uses-permission", "name").equals(Set.of("android.permission.INTERNET",
                "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION",
                "android.permission.POST_NOTIFICATIONS",
                "com.android.alarm.permission.SET_ALARM")));
        NodeList services = manifest.getElementsByTagName("service");
        check(services.getLength() == 1);
        Element screen = (Element)services.item(0);
        check(screen.getAttribute("android:name").equals(".PhoneScreenService")
                && screen.getAttribute("android:exported").equals("false")
                && screen.getAttribute("android:foregroundServiceType").equals("mediaProjection")
                && screen.getAttribute("android:stopWithTask").equals("true"));
        check(values(manifest, "uses-permission-sdk-23", "name").isEmpty());
        String direct = AccessGuide.describe(false, true, true, true);
        check(direct.contains("Clock") && direct.contains("HTTPS") && direct.contains("Enable on this phone"));
        String cloud = AccessGuide.describe(true, false, false, false);
        check(cloud.contains("Enable on this phone") && cloud.contains("Sync copied images and files"));
        check(cloud.contains("Sync copied text") && cloud.contains("Android approval each time"));
        check(cloud.contains("No timer app") && cloud.contains("Maps unavailable") && cloud.contains("No browser"));
        check(cloud.contains("Luma intelligence") && direct.contains("rates and limits apply"));
        check(AccessGuide.failure("timer").contains("manually"));
        check(AccessGuide.failure("open_url").contains("browser"));
        check(!AccessGuide.failure("private user input").contains("private user input"));
        NodeList filters = manifest.getElementsByTagName("intent-filter");
        int navigation = 0, pairing = 0;
        for (int i = 0; i < filters.getLength(); i++) {
            Element filter = (Element)filters.item(i);
            if (!values(filter, "data", "scheme").contains("luma")) continue;
            check(((Element)filter.getParentNode()).getAttribute("android:name").equals(".MainActivity"));
            check(values(filter, "action", "name").equals(Set.of("android.intent.action.VIEW")));
            check(values(filter, "category", "name").containsAll(Set.of("android.intent.category.DEFAULT",
                    "android.intent.category.BROWSABLE")));
            Set<String> hosts = values(filter, "data", "host");
            if (hosts.equals(Set.of("open"))) {
                navigation++;
                check(values(filter, "data", "path").equals(paths));
                check(values(filter, "data", "pathPrefix").equals(Set.of("/workspace/universes/")));
                check(values(filter, "data", "pathPattern").isEmpty());
            } else {
                check(hosts.equals(Set.of("pair")));
                check(values(filter, "data", "path").isEmpty());
                pairing++;
            }
        }
        check(navigation == 1 && pairing == 1);
        for (String page : new String[]{WorkspacePolicy.HOME, "https://luma.kaikoh.io/?code=test&state=test",
                "https://kaikoh.io/auth/passport/consent?authorization_id=example",
                "https://owvqsdeebjfzydywhjzo.supabase.co/auth/v1/oauth/authorize?redirect_uri=https%3A%2F%2Fluma.kaikoh.io%2F"})
            check(WorkspacePolicy.destination(page) == WorkspacePolicy.Destination.IN_APP);
        for (String page : new String[]{"https://accounts.google.com/signin", "https://owvqsdeebjfzydywhjzo.supabase.co/auth/v1/authorize"})
            check(WorkspacePolicy.destination(page) == WorkspacePolicy.Destination.BROWSER_LOGIN);
        for (String page : new String[]{null, "http://luma.kaikoh.io", "https://luma.kaikoh.io:9876/",
                "https://u@luma.kaikoh.io", "https://luma.kaikoh.io@elsewhere.test", "javascript:alert(1)",
                "file:///tmp/test", "intent://test", "content://app.luma.clips", "luma://pair?code=x"})
            check(WorkspacePolicy.destination(page) == WorkspacePolicy.Destination.BLOCK);
        for (String page : new String[]{"https://luma.kaikoh.io.invalid", "https://elsewhere.example.com",
                "https://other.supabase.co/auth/v1/oauth/authorize"})
            check(WorkspacePolicy.destination(page) != WorkspacePolicy.Destination.IN_APP);
        String blob = "blob:https://luma.kaikoh.io/12345678-abcd-4bcd-8def-000000000000";
        check(WorkspacePolicy.export(WorkspacePolicy.HOME + "/notes", blob));
        for (String invalid : new String[]{null, blob + "?x", blob + "'", blob.replace("luma.", ""), "content://app.luma.clips"})
            check(!WorkspacePolicy.export(WorkspacePolicy.HOME, invalid));
        for (String page : new String[]{null, "https://kaikoh.io/", WorkspacePolicy.HOME + "-other", "https://elsewhere.example.com"})
            check(!WorkspacePolicy.export(page, blob));
        check(WorkspacePolicy.filename("Luma.lumakey").equals("Luma.lumakey"));
        check(WorkspacePolicy.filename("../../file").equals("Luma-file"));
        System.out.println("PASS  Android navigation manifest, exact routes, first-party account policy and pairing separation.");
    }
}
