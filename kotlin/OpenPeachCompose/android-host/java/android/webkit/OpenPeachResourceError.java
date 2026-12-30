package android.webkit;

/** A page's failed request. Only android.webkit itself can extend WebResourceError. */
public final class OpenPeachResourceError extends WebResourceError {
    private final int code;
    private final String description;

    public OpenPeachResourceError(int code, String description) {
        this.code = code;
        this.description = description;
    }

    @Override
    public int getErrorCode() {
        return code;
    }

    @Override
    public CharSequence getDescription() {
        return description;
    }
}
