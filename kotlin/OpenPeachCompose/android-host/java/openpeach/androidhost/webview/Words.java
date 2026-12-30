package openpeach.androidhost.webview;

import android.graphics.Rect;
import android.os.Bundle;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;
import org.w3c.dom.Node;

/**
 * What an accessibility service reads in a page: Chromium's accessibility tree, cut into the parts Android's WebView
 * reports, at the places Chromium's layout gave them.
 */
public final class Words extends AccessibilityNodeProvider {
    private static final Set<String> CONTROLS = new HashSet<>(Arrays.asList("button", "link", "checkbox", "radio", "switch", "tab", "menuitem",
        "menuitemcheckbox", "menuitemradio", "option", "combobox", "slider", "spinbutton", "DisclosureTriangle", "PopUpButton"));
    private static final Set<String> FIELDS = new HashSet<>(Arrays.asList("textbox", "searchbox", "TextField"));
    /**
     * The roles whose own name Android's WebView gives as a description. A container's becomes its title and any other's
     * a supplemental description, which Android 13's services don't know (BrowserAccessibilityAndroid::ComputeAndroidNameTo,
     * SupportsNamingWithChildContent and IsImage in Chromium 159.0.8154.107).
     */
    private static final Set<String> DESCRIBED = new HashSet<>(Arrays.asList("button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link",
        "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "row", "rowheader", "switch", "tab", "tooltip", "treeitem",
        "Canvas", "doc-cover", "graphics-symbol", "image", "img", "SvgRoot"));
    private static final Set<String> TEXT = new HashSet<>(Arrays.asList("StaticText", "LineBreak", "InlineTextBox"));

    private static int revision;

    private static final class Part {
        String text;
        String label;
        String role;
        Rect at;
    }

    private final Page page;
    private final List<Part> parts = new ArrayList<>();
    private final Map<String, JSONObject> nodes = new HashMap<>();
    /** In pixels: pages are zoomed to the device's own density. */
    private final Map<Integer, double[]> places = new HashMap<>();

    /** Changes whenever some page reads differently, which can happen without a changed pixel. */
    public static int revision() {
        return revision;
    }

    static void changed() {
        revision++;
    }

    /** @param trees Accessibility.getFullAXTree of each frame, the page's own first
     *  @param snapshot DOMSnapshot.captureSnapshot, which places the same DOM nodes
     *  @param scrolled the boxes scrolled inside the page, from webview-observer.js */
    Words(Page page, List<JSONObject> trees, JSONObject snapshot, JSONArray scrolled) {
        this.page = page;
        if (snapshot != null) place(snapshot, scrolled);
        for (JSONObject tree : trees) {
            nodes.clear();
            JSONArray listed = tree.optJSONArray("nodes");
            for (int at = 0; at < listed.length(); at++) nodes.put(listed.optJSONObject(at).optString("nodeId"), listed.optJSONObject(at));
            if (listed.length() > 0) visit(listed.optJSONObject(0));
        }
    }

    boolean says(Words other) {
        if (parts.size() != other.parts.size()) return false;
        for (int at = 0; at < parts.size(); at++) {
            Part mine = parts.get(at);
            Part its = other.parts.get(at);
            if (!mine.at.equals(its.at) || !String.valueOf(mine.text).equals(String.valueOf(its.text)) || !String.valueOf(mine.label).equals(String.valueOf(its.label))) return false;
        }
        return true;
    }

    /**
     * How far WebView's tree is behind the picture for each node in a scrolled box. The tree counts whole CSS pixels of a
     * scroll only: AXObject::GetScrollOffset is a gfx::Point, which AXTree::RelativeToTreeBounds takes off. Measured with
     * uiautomator on WebView 159.0.8154.107 (Android 13, density 2.8125): a box scrolled by 28, 56, 84 and 109 pixels was
     * at 25.3, 53.4, 81.6 and 106.9, each and up to 5/16 more. An eighth fits all four.
     */
    private double[][] behind(JSONObject nodes, JSONArray scrolled) {
        JSONArray parents = nodes.optJSONArray("parentIndex");
        JSONArray types = nodes.optJSONArray("nodeType");
        Map<Integer, JSONArray> boxes = new HashMap<>();
        for (int at = 0; at < scrolled.length(); at++) boxes.put(scrolled.optJSONArray(at).optInt(0), scrolled.optJSONArray(at));
        Set<Integer> apart = new HashSet<>();
        JSONArray pseudo = nodes.optJSONObject("pseudoType") == null ? new JSONArray() : nodes.optJSONObject("pseudoType").optJSONArray("index");
        for (int at = 0; at < pseudo.length(); at++) apart.add(pseudo.optInt(at));
        double[][] behind = new double[parents.length()][];
        double[][] inside = new double[parents.length()][];
        int elements = 0;
        // A parent comes before its children, and elements are in the order of querySelectorAll, which leaves shadow trees out.
        for (int at = 0; at < behind.length; at++) {
            int parent = parents.optInt(at);
            behind[at] = inside[at] = parent < 0 ? new double[2] : inside[parent];
            if (apart.contains(parent) || types.optInt(at) == Node.DOCUMENT_FRAGMENT_NODE) apart.add(at);
            if (types.optInt(at) != Node.ELEMENT_NODE || apart.contains(at)) continue;
            JSONArray box = boxes.get(elements++);
            if (box != null) inside[at] = new double[] {behind[at][0] + behind(box.optDouble(1)), behind[at][1] + behind(box.optDouble(2))};
        }
        return behind;
    }

    private double behind(double scrolled) {
        return scrolled < 1 ? 0 : Math.round(scrolled * page.density()) - Math.floor(scrolled) * page.density() - 0.125;
    }

    private void place(JSONObject snapshot, JSONArray scrolled) {
        JSONArray documents = snapshot.optJSONArray("documents");
        double[][] origins = new double[documents.length()][];
        origins[0] = new double[] {0, 0};
        for (int index = 0; index < documents.length(); index++) {
            JSONObject document = documents.optJSONObject(index);
            // A frame that isn't laid out has no place of its own.
            if (origins[index] == null) continue;
            double left = origins[index][0] - document.optDouble("scrollOffsetX", 0);
            double top = origins[index][1] - document.optDouble("scrollOffsetY", 0);
            JSONArray ids = document.optJSONObject("nodes").optJSONArray("backendNodeId");
            JSONArray owners = document.optJSONObject("layout").optJSONArray("nodeIndex");
            JSONArray bounds = document.optJSONObject("layout").optJSONArray("bounds");
            double[][] behind = index == 0 ? behind(document.optJSONObject("nodes"), scrolled) : null;
            Map<Integer, double[]> byIndex = new HashMap<>();
            for (int at = 0; at < owners.length(); at++) {
                JSONArray box = bounds.optJSONArray(at);
                double[] late = behind == null ? new double[2] : behind[owners.optInt(at)];
                double[] placed = {left + box.optDouble(0) + late[0], top + box.optDouble(1) + late[1], box.optDouble(2), box.optDouble(3)};
                byIndex.put(owners.optInt(at), placed);
                places.put(ids.optInt(owners.optInt(at)), placed);
            }
            JSONObject inner = document.optJSONObject("nodes").optJSONObject("contentDocumentIndex");
            for (int at = 0; inner != null && at < inner.optJSONArray("index").length(); at++) {
                origins[inner.optJSONArray("value").optInt(at)] = byIndex.get(inner.optJSONArray("index").optInt(at));
            }
        }
    }

    private static String said(JSONObject node, String of) {
        JSONObject value = node.optJSONObject(of);
        return value == null ? "" : value.optString("value");
    }

    private void visit(JSONObject node) {
        String role = said(node, "role");
        String name = said(node, "name");
        boolean ignored = node.optBoolean("ignored");
        if (!ignored && CONTROLS.contains(role)) {
            add(node, role.equals("checkbox") || role.equals("radio") || role.equals("switch") ? "switch" : "button", isWritten(node) ? null : name, description(node));
            // Only a link keeps its parts beside it (BrowserAccessibilityAndroid::ComputeIsLeaf).
            if (role.equals("link")) visitChildren(node);
            return;
        }
        if (!ignored && FIELDS.contains(role)) {
            add(node, "textbox", said(node, "value"), description(node));
            return;
        }
        List<JSONObject> children = new ArrayList<>();
        collect(node, children);
        if (!ignored && role.equals("StaticText")) {
            add(node, "text", name, null);
            return;
        }
        boolean onlyText = !children.isEmpty();
        StringBuilder words = new StringBuilder();
        for (JSONObject child : children) {
            onlyText &= TEXT.contains(said(child, "role"));
            words.append(said(child, "name"));
        }
        if (!ignored && onlyText && node.has("parentId")) {
            add(node, "text", words.toString(), null);
            return;
        }
        if (!ignored && node.has("parentId")) add(node, "text", null, description(node));
        for (JSONObject child : children) visit(child);
    }

    private void visitChildren(JSONObject node) {
        List<JSONObject> children = new ArrayList<>();
        collect(node, children);
        for (JSONObject child : children) visit(child);
    }

    private static JSONObject nameSource(JSONObject node) {
        JSONArray sources = node.optJSONObject("name") == null ? null : node.optJSONObject("name").optJSONArray("sources");
        for (int at = 0; sources != null && at < sources.length(); at++) {
            JSONObject source = sources.optJSONObject(at);
            if (source.has("value") && !source.optBoolean("superseded")) return source;
        }
        return new JSONObject();
    }

    /** A name the author wrote for services, or took from another element, isn't text on the screen. */
    private static boolean isWritten(JSONObject node) {
        JSONObject source = nameSource(node);
        String attribute = source.optString("attribute");
        return source.optString("type").equals("relatedElement") || attribute.equals("aria-label") || attribute.equals("alt");
    }

    private static String description(JSONObject node) {
        if (!isWritten(node) || nameSource(node).optString("type").equals("relatedElement") || !DESCRIBED.contains(said(node, "role"))) return null;
        JSONArray properties = node.optJSONArray("properties");
        for (int at = 0; properties != null && at < properties.length(); at++) {
            // aria-pressed makes a button a toggle, which isn't one of them.
            if (properties.optJSONObject(at).optString("name").equals("pressed")) return null;
        }
        return said(node, "name");
    }

    /** The children that count: an ignored node stands for its own children. */
    private void collect(JSONObject node, List<JSONObject> into) {
        JSONArray ids = node.optJSONArray("childIds");
        for (int at = 0; ids != null && at < ids.length(); at++) {
            JSONObject child = nodes.get(ids.optString(at));
            if (child == null) continue;
            if (child.optBoolean("ignored")) collect(child, into);
            else into.add(child);
        }
    }

    private void add(JSONObject node, String role, String text, String label) {
        double[] box = places.get(node.optInt("backendDOMNodeId"));
        boolean silent = (text == null || text.trim().isEmpty()) && (label == null || label.isEmpty());
        if (box == null || silent && role.equals("text")) return;
        // WebView tells services the whole CSS pixels that hold the device pixels a part touches, cut to device pixels.
        // Measured with uiautomator on WebView 159.0.8154.107 (Android 13, density 2.8125) against this snapshot.
        Rect at = new Rect(before(box[0]), before(box[1]), after(box[0] + box[2]), after(box[1] + box[3]));
        Part part = new Part();
        part.role = role;
        part.text = text;
        part.label = label == null || label.isEmpty() ? null : label;
        part.at = at;
        parts.add(part);
    }

    private static int within(int edge, int size) {
        return Math.max(0, Math.min(edge, size));
    }

    private int before(double edge) {
        return (int) (Math.floor(Math.floor(edge) / page.density()) * page.density());
    }

    private int after(double edge) {
        return (int) (Math.ceil(Math.ceil(edge) / page.density()) * page.density());
    }

    @Override
    public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
        AccessibilityNodeInfo info;
        if (id == View.NO_ID) {
            info = AccessibilityNodeInfo.obtain(page.web);
            page.web.onInitializeAccessibilityNodeInfo(info);
            for (int at = 0; at < parts.size(); at++) info.addChild(page.web, at);
            return info;
        }
        if (id < 0 || id >= parts.size()) return null;
        Part part = parts.get(id);
        info = AccessibilityNodeInfo.obtain(page.web, id);
        info.setParent(page.web);
        info.setPackageName(page.web.getContext().getPackageName());
        info.setClassName(part.role.equals("textbox") ? "android.widget.EditText" : part.role.equals("button") ? "android.widget.Button"
            : part.role.equals("switch") ? "android.widget.CheckBox" : "android.widget.TextView");
        info.setText(part.text);
        info.setContentDescription(part.label);
        info.setClickable(part.role.equals("button") || part.role.equals("switch"));
        info.setCheckable(part.role.equals("switch"));
        info.setEditable(part.role.equals("textbox"));
        info.setVisibleToUser(true);
        int[] corner = new int[2];
        page.web.getLocationOnScreen(corner);
        int width = page.web.getWidth();
        int height = page.web.getHeight();
        // One the view doesn't show stands at the edge it is behind, without any size there (AXTree::RelativeToTreeBounds).
        Rect at = new Rect(within(part.at.left, width), within(part.at.top, height), within(part.at.right, width), within(part.at.bottom, height));
        at.offset(corner[0], corner[1]);
        info.setBoundsInScreen(at);
        return info;
    }

    @Override
    public boolean performAction(int id, int action, Bundle arguments) {
        return id == View.NO_ID && page.web.performAccessibilityAction(action, arguments);
    }
}
