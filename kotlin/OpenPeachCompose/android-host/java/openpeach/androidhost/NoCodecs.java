package openpeach.androidhost;

import android.media.MediaCodec;
import java.io.IOException;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowMediaCodec;

/**
 * This host decodes no video or sound, and MediaCodecList says so. Robolectric's codecs only pass bytes through, so an app
 * would take a film that never shows for a working one. A codec that can't be made lets it use what it has for such phones.
 */
@Implements(MediaCodec.class)
public class NoCodecs extends ShadowMediaCodec {
    @Implementation
    protected static MediaCodec createDecoderByType(String type) throws IOException {
        throw missing(type);
    }

    @Implementation
    protected static MediaCodec createEncoderByType(String type) throws IOException {
        throw missing(type);
    }

    @Implementation
    protected static MediaCodec createByCodecName(String name) throws IOException {
        throw missing(name);
    }

    private static IOException missing(String what) {
        return new IOException("OpenPeach has no codec for " + what);
    }
}
