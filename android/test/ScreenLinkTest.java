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
                "/clipboard", "/pair", "/usage", "/settings"));
        check(paths.size() == ScreenLink.values().length);
        for (String path : paths) {
            String url = "luma://open" + path;
            ScreenLink route = ScreenLink.parse(url);
            check(route == ScreenLink.valueOf(path.substring(1).toUpperCase(Locale.ROOT)));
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
                "luma://open/execute", "luma://open/Goals", "luma://open//home"})
            check(ScreenLink.parse(invalid) == null);

        // The OS should offer only these paths, with invitations in a separate filter.
        Element manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(new File("AndroidManifest.xml")).getDocumentElement();
        check(values(manifest, "uses-permission", "name").equals(Set.of("android.permission.INTERNET",
                "com.android.alarm.permission.SET_ALARM")));
        check(values(manifest, "uses-permission-sdk-23", "name").isEmpty());
        String direct = AccessGuide.describe(false, true, true, true);
        check(direct.contains("Clock") && direct.contains("HTTPS") && direct.contains("Enable on this phone"));
        String cloud = AccessGuide.describe(true, false, false, false);
        check(!cloud.contains("Enable on this phone") && cloud.contains("unavailable with Luma sync"));
        check(cloud.contains("No timer app") && cloud.contains("Maps unavailable") && cloud.contains("No browser"));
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
                check(values(filter, "data", "pathPrefix").isEmpty());
                check(values(filter, "data", "pathPattern").isEmpty());
            } else {
                check(hosts.equals(Set.of("pair")));
                check(values(filter, "data", "path").isEmpty());
                pairing++;
            }
        }
        check(navigation == 1 && pairing == 1);
        System.out.println("PASS  Android navigation manifest, seven exact destinations, malformed links, arguments and pairing separation.");
    }
}
