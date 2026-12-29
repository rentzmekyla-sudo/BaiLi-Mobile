package cn.baili.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class Vault {
    private static final String ALIAS = "baili-settings-v1";
    private final SharedPreferences prefs;

    Vault(Context context) {
        prefs = context.getSharedPreferences("baili", Context.MODE_PRIVATE);
    }

    private SecretKey secret() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        SecretKey current = (SecretKey)ks.getKey(ALIAS, null);
        if (current != null) return current;
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return gen.generateKey();
    }

    private synchronized void save(String name, JSONObject value) throws Exception {
        SharedPreferences.Editor editor = prefs.edit();
        if (value == null) {
            editor.remove(name);
        } else {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secret());
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = cipher.doFinal(value.toString().getBytes(StandardCharsets.UTF_8));
            String record = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                    + "." + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            editor.putString(name, record);
        }
        if (!editor.commit()) throw new ClientProblem("手机没有保存成功，请检查剩余空间。");
    }

    synchronized JSONObject get(String name) throws Exception {
        String record = prefs.getString(name, null);
        if (record == null) return new JSONObject();
        String[] parts = record.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] plain = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
        try {
            return new JSONObject(new String(plain, StandardCharsets.UTF_8));
        } finally {
            Arrays.fill(plain, (byte)0);
        }
    }

    static final String PICPI = "https://api.picpi.top/v1";

    synchronized JSONObject info() throws Exception {
        JSONObject api = get("api");
        JSONObject image = get("imageApi");
        JSONObject pc = get("pc");
        return new JSONObject().put("base", api.optString("base"))
                .put("hasKey", !api.optString("key").isEmpty())
                .put("imageBase", image.optString("base"))
                .put("hasImageKey", !image.optString("key").isEmpty())
                .put("hasPicpiKey", !get("picpiApi").optString("key").isEmpty())
                .put("pc", pc.has("token") ? new JSONObject(pc, new String[]{"url","name","workspace"}) : JSONObject.NULL);
    }

    synchronized JSONObject saveApi(JSONObject data) throws Exception {
        return configure("api", data);
    }

    synchronized JSONObject saveImageApi(JSONObject data) throws Exception {
        if ("picpi".equals(data.optString("provider"))) {
            if (!PICPI.equals(data.optString("base")))
                throw new ClientProblem("请重新选择 PicPi 生图配置。");
            return configure("picpiApi", data);
        }
        return configure("imageApi", data);
    }

    private JSONObject configure(String slot, JSONObject data) throws Exception {
        boolean clear = data.optBoolean("clear");
        String base = data.optString("base").trim().replaceFirst("/+$", "");
        String key = data.optString("key").trim();
        if (clear && (base.isEmpty() || slot.equals("imageApi") || slot.equals("picpiApi"))) {
            save(slot, null);
            return info();
        }
        Connection.checkBase(base, false);
        if (clear) key = "";
        else if (key.isEmpty()) {
            JSONObject old = get(slot);
            if (!base.equals(old.optString("base")) && !old.optString("key").isEmpty())
                throw new ClientProblem("更换接口地址后，请重新填写密钥。");
            key = old.optString("key");
        }
        if (!key.isEmpty() && !key.matches("[!-~]{1,8192}"))
            throw new ClientProblem("请检查密钥是否包含空格或换行。");
        save(slot, new JSONObject().put("base", base).put("key", key));
        return info();
    }

    synchronized JSONObject setPc(JSONObject pc) throws Exception {
        save("pc", pc);
        return info();
    }
}
