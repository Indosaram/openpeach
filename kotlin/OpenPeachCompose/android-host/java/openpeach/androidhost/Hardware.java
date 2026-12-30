package openpeach.androidhost;

import android.app.Application;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import java.io.InputStream;
import javax.xml.parsers.DocumentBuilderFactory;
import org.robolectric.Shadows;
import org.robolectric.shadows.ShadowNetworkCapabilities;
import org.robolectric.shadows.ShadowPackageManager;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/** What a phone has, for the apps that ask first. Robolectric's has nothing, and only mobile data. */
final class Hardware {
    private Hardware() {}

    static void declare(Application app) throws Exception {
        ShadowPackageManager packages = Shadows.shadowOf(app.getPackageManager());
        // What Android has every phone declare: frameworks/native/data/etc at android13-release.
        try (InputStream listed = Hardware.class.getResourceAsStream("/handheld_core_hardware.xml")) {
            NodeList features = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(listed).getElementsByTagName("feature");
            for (int at = 0; at < features.getLength(); at++) packages.setSystemFeature(((Element) features.item(at)).getAttribute("name"), true);
        }
        // Goes with every camera (android.hardware.camera.xml in the same place).
        packages.setSystemFeature(PackageManager.FEATURE_CAMERA_ANY, true);

        // The app is on this computer's own network, which isn't paid by the megabyte.
        ConnectivityManager networks = app.getSystemService(ConnectivityManager.class);
        Shadows.shadowOf(networks).setActiveNetworkInfo(networks.getNetworkInfo(ConnectivityManager.TYPE_WIFI));
        NetworkCapabilities wifi = ShadowNetworkCapabilities.newInstance();
        Shadows.shadowOf(wifi).addTransportType(NetworkCapabilities.TRANSPORT_WIFI);
        for (int can : new int[] {NetworkCapabilities.NET_CAPABILITY_INTERNET, NetworkCapabilities.NET_CAPABILITY_VALIDATED, NetworkCapabilities.NET_CAPABILITY_NOT_METERED}) {
            Shadows.shadowOf(wifi).addCapability(can);
        }
        Shadows.shadowOf(networks).setNetworkCapabilities(networks.getActiveNetwork(), wifi);
    }
}
