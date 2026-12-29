package cn.baili.mobile;

import java.io.IOException;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URI;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;

/** Check the connected peer too, so a DNS change cannot direct a signed image link to a LAN service. */
final class PublicImage extends SSLSocketFactory {
    private final SSLSocketFactory tls = HttpsURLConnection.getDefaultSSLSocketFactory();

    static HttpsURLConnection open(String url) throws Exception {
        if (url.length() > 16384) throw new ClientProblem("图片链接过长。");
        URI uri;
        try { uri = new URI(url); }
        catch (Exception malformed) { throw new ClientProblem("生图服务返回的图片地址无效。"); }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
                uri.getUserInfo() != null || uri.getFragment() != null ||
                (uri.getPort() != -1 && uri.getPort() != 443)) throw new ClientProblem("仅支持公网 HTTPS 图片链接。");
        for (InetAddress address : InetAddress.getAllByName(uri.getHost()))
            if (!external(address)) throw new ClientProblem("已拒绝非公网图片链接。");
        HttpsURLConnection net = (HttpsURLConnection) uri.toURL().openConnection(Proxy.NO_PROXY);
        net.setInstanceFollowRedirects(false);
        net.setUseCaches(false);
        net.setConnectTimeout(15000);
        net.setReadTimeout(60000);
        net.setSSLSocketFactory(new PublicImage());
        return net;
    }

    private static boolean external(InetAddress ip) {
        if (ip == null || ip.isAnyLocalAddress() || ip.isLoopbackAddress() || ip.isLinkLocalAddress()
                || ip.isSiteLocalAddress() || ip.isMulticastAddress()) return false;
        byte[] address = ip.getAddress();
        int a = address[0] & 255, b = address[1] & 255, c = address[2] & 255;
        if (address.length == 16) {
            int d = address[3] & 255;
            return (a & 224) == 32 && !(a == 32 && (b == 2 || b == 1 && (c < 2 || c == 13 && d == 184)));
        }
        return a > 0 && a < 224 && !(a == 100 && b >= 64 && b < 128)
                && !(a == 192 && (b == 0 || b == 88 && c == 99))
                && !(a == 198 && (b == 18 || b == 19 || b == 51 && c == 100))
                && !(a == 203 && b == 0 && c == 113);
    }

    private static InetAddress check(InetAddress ip) throws IOException {
        if (!external(ip)) throw new IOException("Private address");
        return ip;
    }

    @Override public String[] getDefaultCipherSuites() { return tls.getDefaultCipherSuites(); }
    @Override public String[] getSupportedCipherSuites() { return tls.getSupportedCipherSuites(); }
    @Override public Socket createSocket(Socket socket, String host, int port, boolean close) throws IOException {
        check(socket.getInetAddress());
        return tls.createSocket(socket, host, port, close);
    }
    @Override public Socket createSocket(String host, int port) throws IOException {
        return createSocket(InetAddress.getByName(host), port);
    }
    @Override public Socket createSocket(String host, int port, InetAddress local, int bindPort) throws IOException {
        return createSocket(InetAddress.getByName(host), port, local, bindPort);
    }
    @Override public Socket createSocket(InetAddress ip, int port) throws IOException {
        return tls.createSocket(check(ip), port);
    }
    @Override public Socket createSocket(InetAddress ip, int port, InetAddress local, int bindPort) throws IOException {
        return tls.createSocket(check(ip), port, local, bindPort);
    }
}
