package com.supadrive.android.security;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.supadrive.android.model.SupadriveModels.Session;
import com.supadrive.android.model.SupadriveModels.Space;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class SecureStateStore {
    private static final String KEY_ALIAS = "supadrive_mobile_state";
    private static final String PREFS = "supadrive_secure_state";
    private static final String SESSION = "session";
    private static final String SPACE = "space";
    private static final String PENDING_DEVICE = "pending_device";

    private final SharedPreferences preferences;

    public SecureStateStore(Context context) {
        preferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public synchronized void saveSession(Session session) {
        try {
            write(SESSION, session.toJson().toString());
            preferences.edit().remove(PENDING_DEVICE).apply();
        } catch (Exception error) {
            throw new IllegalStateException("Could not save Supadrive session", error);
        }
    }

    public synchronized Session loadSession() {
        try {
            String value = read(SESSION);
            return value == null ? null : Session.fromJson(new JSONObject(value));
        } catch (Exception error) {
            clear();
            return null;
        }
    }

    public synchronized void saveSpace(Space space) {
        try {
            write(SPACE, space.toJson().toString());
        } catch (Exception error) {
            throw new IllegalStateException("Could not save selected Space", error);
        }
    }

    public synchronized Space loadSpace() {
        try {
            String value = read(SPACE);
            return value == null ? null : Space.fromJson(new JSONObject(value));
        } catch (Exception error) {
            preferences.edit().remove(SPACE).apply();
            return null;
        }
    }

    public synchronized void clearSpace() {
        preferences.edit().remove(SPACE).apply();
    }

    public synchronized String deviceID() {
        Session session = loadSession();
        if (session != null) {
            return session.deviceID;
        }
        try {
            String existing = read(PENDING_DEVICE);
            if (existing != null) {
                return existing;
            }
        } catch (Exception ignored) {
            preferences.edit().remove(PENDING_DEVICE).apply();
        }
        String created = "android-" + UUID.randomUUID();
        write(PENDING_DEVICE, created);
        return created;
    }

    public synchronized void clear() {
        preferences.edit().clear().apply();
    }

    private void write(String name, String value) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                    + "." + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            preferences.edit().putString(name, encoded).apply();
        } catch (Exception error) {
            throw new IllegalStateException("Could not secure Supadrive state", error);
        }
    }

    private String read(String name) throws Exception {
        String encoded = preferences.getString(name, null);
        if (encoded == null) {
            return null;
        }
        String[] parts = encoded.split("\\.", 2);
        if (parts.length != 2) {
            throw new IllegalStateException("Invalid secure state");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
                Cipher.DECRYPT_MODE,
                key(),
                new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP))
        );
        byte[] clear = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
        return new String(clear, StandardCharsets.UTF_8);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) {
            return (SecretKey) store.getKey(KEY_ALIAS, null);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }
}
