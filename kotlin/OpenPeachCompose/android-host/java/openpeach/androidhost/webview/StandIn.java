package openpeach.androidhost.webview;

import android.util.Log;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Lets a plain object stand in for an interface the SDK hides (android.webkit.WebViewProvider) or an app may not
 * have (androidx.webkit's boundary): each call goes to the object's method of the same name and parameters.
 */
final class StandIn implements InvocationHandler {
    static final String LOG = "OpenPeachWebView";
    private static final Set<String> MISSING = ConcurrentHashMap.newKeySet();

    private final Object target;
    private final Map<String, Method> own = new ConcurrentHashMap<>();

    StandIn(Object target) {
        this.target = target;
        for (Class<?> type = target.getClass(); type != Object.class; type = type.getSuperclass()) {
            for (Method method : type.getDeclaredMethods()) {
                if (own.putIfAbsent(signature(method), method) == null) method.setAccessible(true);
            }
        }
    }

    static Object as(String type, Object target) {
        try {
            Class<?> face = Class.forName(type);
            return Proxy.newProxyInstance(face.getClassLoader(), new Class<?>[] {face}, new StandIn(target));
        } catch (ClassNotFoundException missing) {
            throw new IllegalStateException(missing);
        }
    }

    /** Calls a method of an androidx.webkit boundary interface on the handler the library passed in. */
    static Object ask(InvocationHandler handler, String boundary, String name, Object... args) {
        try {
            for (Method method : Class.forName("org.chromium.support_lib_boundary." + boundary).getMethods()) {
                if (method.getName().equals(name) && method.getParameterCount() == args.length) return handler.invoke(null, method, args);
            }
            throw new IllegalStateException(boundary + " has no " + name);
        } catch (Throwable failed) {
            throw new IllegalStateException(failed);
        }
    }

    private static String signature(Method method) {
        StringBuilder words = new StringBuilder(method.getName());
        for (Class<?> type : method.getParameterTypes()) words.append(' ').append(type.getName());
        return words.toString();
    }

    @Override
    public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
        if (method.getDeclaringClass() == Object.class) {
            switch (method.getName()) {
                case "equals": return proxy == args[0];
                case "hashCode": return System.identityHashCode(proxy);
                default: return target.toString();
            }
        }
        Method mine = own.computeIfAbsent(signature(method), name -> alike(method));
        if (mine == null) {
            String name = method.getDeclaringClass().getSimpleName() + "." + method.getName();
            if (MISSING.add(name)) Log.w(LOG, name + " does nothing in OpenPeach");
            return nothing(method.getReturnType());
        }
        try {
            return mine.invoke(target, args);
        } catch (InvocationTargetException failed) {
            throw failed.getCause();
        }
    }

    /** A method that takes a hidden type can only declare a wider one. */
    private Method alike(Method asked) {
        for (Method method : target.getClass().getDeclaredMethods()) {
            if (!method.getName().equals(asked.getName()) || method.getParameterCount() != asked.getParameterCount()) continue;
            boolean fits = true;
            for (int at = 0; at < asked.getParameterCount(); at++) fits &= method.getParameterTypes()[at].isAssignableFrom(asked.getParameterTypes()[at]);
            if (!fits) continue;
            method.setAccessible(true);
            return method;
        }
        return null;
    }

    private static Object nothing(Class<?> type) {
        if (type == boolean.class) return false;
        if (type == int.class) return 0;
        if (type == float.class) return 0f;
        return null;
    }
}
