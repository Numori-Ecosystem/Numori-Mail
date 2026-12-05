package mail.numori.plugin

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small encrypted files for the background check: the snapshot (account
 * settings and credentials) and the updates waiting for the app. AES-GCM
 * with a key in the Android Keystore, which never leaves it; the files are in
 * the app's no-backup folder, so they are not copied off the device.
 */
internal class SecureStore(context: Context) {
    private val folder = File(context.noBackupFilesDir, "numori-mail").apply { mkdirs() }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    @Synchronized
    fun read(name: String): String? {
        val file = File(folder, name)
        if (!file.exists()) return null
        return try {
            val bytes = Base64.decode(file.readText(), Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_SIZE))
            String(cipher.doFinal(bytes, IV_SIZE, bytes.size - IV_SIZE), Charsets.UTF_8)
        } catch (e: Exception) {
            // A key the system dropped (a new lock screen on some devices):
            // the app writes a new snapshot when it next runs.
            file.delete()
            null
        }
    }

    @Synchronized
    fun write(name: String, value: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val target = File(folder, name)
        val temp = File(folder, "$name.tmp")
        temp.writeText(Base64.encodeToString(sealed, Base64.NO_WRAP))
        temp.renameTo(target)
    }

    @Synchronized
    fun delete(name: String) {
        File(folder, name).delete()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "numori-mail-background"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
    }
}
