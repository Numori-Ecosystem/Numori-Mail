package mail.numori.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

/**
 * Numori Mail as a mail app: other apps' "send email" (ACTION_SENDTO) and
 * links (ACTION_VIEW) with a mailto: address open the composer. Capacitor's
 * App plugin passes on VIEW intents only (appUrlOpen, getLaunchUrl), so a
 * mailto: SENDTO is handed to it as a VIEW; the page does the rest.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        asView(getIntent());
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        asView(intent);
        super.onNewIntent(intent);
    }

    private static void asView(Intent intent) {
        if (intent == null || !Intent.ACTION_SENDTO.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data != null && "mailto".equalsIgnoreCase(data.getScheme())) intent.setAction(Intent.ACTION_VIEW);
    }
}
