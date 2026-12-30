package openpeach.androidhost;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodType;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.junit.runners.model.InitializationError;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.interceptors.AndroidInterceptors;
import org.robolectric.internal.bytecode.Interceptor;
import org.robolectric.internal.bytecode.MethodRef;
import org.robolectric.internal.bytecode.MethodSignature;
import org.robolectric.util.Function;

/** Robolectric, except that System.currentTimeMillis tells an app the time. Robolectric answers how long the app ran. */
public final class HostRunner extends RobolectricTestRunner {
    public HostRunner(Class<?> type) throws InitializationError {
        super(type);
    }

    @Override
    protected Collection<Interceptor> findInterceptors() {
        List<Interceptor> all = new ArrayList<>(super.findInterceptors());
        all.replaceAll(each -> each instanceof AndroidInterceptors.SystemTimeInterceptor ? new NanoTime() : each);
        return all;
    }

    /** System.nanoTime stays with the framework's own uptime, which moves by whole frames. Robolectric makes its own instance. */
    public static final class NanoTime extends Interceptor {
        private final Interceptor both = new AndroidInterceptors.SystemTimeInterceptor();

        public NanoTime() {
            super(new MethodRef(System.class, "nanoTime"));
        }

        @Override
        public Function<Object, Object> handle(MethodSignature called) {
            return both.handle(called);
        }

        @Override
        public MethodHandle getMethodHandle(String name, MethodType type) throws NoSuchMethodException, IllegalAccessException {
            return both.getMethodHandle(name, type);
        }
    }
}
