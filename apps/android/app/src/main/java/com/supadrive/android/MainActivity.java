package com.supadrive.android;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import com.supadrive.android.model.SupadriveModels.Session;
import com.supadrive.android.model.SupadriveModels.Space;
import com.supadrive.android.network.SupadriveApi;
import com.supadrive.android.security.SecureStateStore;

import org.json.JSONException;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final SupadriveApi api = new SupadriveApi();
    private SecureStateStore stateStore;
    private TextView title;
    private TextView subtitle;
    private TextView status;
    private EditText email;
    private EditText code;
    private Button sendCode;
    private Button verifyCode;
    private TextView account;
    private ListView spacesList;
    private Button signOut;
    private List<Space> availableSpaces = new ArrayList<>();
    private String pendingEmail;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        stateStore = new SecureStateStore(this);
        buildView();
        Session session = stateStore.loadSession();
        if (session == null) {
            showSignedOut();
        } else {
            showLoading("Loading your Spaces…");
            loadSpaces(session);
        }
    }

    @Override
    protected void onDestroy() {
        network.shutdownNow();
        super.onDestroy();
    }

    private void buildView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(24), dp(48), dp(24), dp(24));
        root.setBackgroundColor(Color.WHITE);

        title = text("Supadrive", 30);
        title.setTextColor(Color.rgb(20, 20, 22));
        root.addView(title, margins(0, 0, 0, dp(8)));
        subtitle = text("Sign in to browse your Spaces.", 16);
        subtitle.setTextColor(Color.rgb(90, 90, 95));
        root.addView(subtitle, margins(0, 0, 0, dp(24)));

        status = text("", 15);
        root.addView(status, margins(0, 0, 0, dp(16)));

        email = input("Email", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        root.addView(email, margins(0, 0, 0, dp(10)));
        sendCode = button("Email me a login code");
        sendCode.setOnClickListener(ignored -> requestCode());
        root.addView(sendCode, margins(0, 0, 0, dp(14)));

        code = input("Login code", InputType.TYPE_CLASS_NUMBER);
        root.addView(code, margins(0, 0, 0, dp(10)));
        verifyCode = button("Sign in");
        verifyCode.setOnClickListener(ignored -> verify());
        root.addView(verifyCode, margins(0, 0, 0, dp(24)));

        account = text("", 15);
        root.addView(account, margins(0, 0, 0, dp(8)));

        spacesList = new ListView(this);
        LinearLayout.LayoutParams listParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1
        );
        root.addView(spacesList, listParams);
        spacesList.setOnItemClickListener((parent, view, position, id) -> openSpace(availableSpaces.get(position)));

        signOut = button("Sign out");
        signOut.setOnClickListener(ignored -> signOut());
        root.addView(signOut, margins(0, dp(12), 0, 0));

        setContentView(root);
    }

    private void requestCode() {
        String value = email.getText().toString().trim().toLowerCase();
        if (value.isEmpty()) {
            showError("Enter your email address.");
            return;
        }
        setAuthEnabled(false);
        status.setText("Sending a login code…");
        network.execute(() -> {
            try {
                api.requestLoginCode(value);
                runOnUiThread(() -> {
                    pendingEmail = value;
                    code.setVisibility(View.VISIBLE);
                    verifyCode.setVisibility(View.VISIBLE);
                    showMessage("Check your email for the Supadrive code.");
                    setAuthEnabled(true);
                    code.requestFocus();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    showError(error.getMessage());
                    setAuthEnabled(true);
                });
            }
        });
    }

    private void verify() {
        String enteredCode = code.getText().toString().trim();
        if (pendingEmail == null || enteredCode.isEmpty()) {
            showError("Request a code, then enter it here.");
            return;
        }
        setAuthEnabled(false);
        showMessage("Signing in…");
        network.execute(() -> {
            try {
                Session session = api.verifyLoginCode(pendingEmail, enteredCode, stateStore.deviceID());
                stateStore.saveSession(session);
                runOnUiThread(() -> showLoading("Loading your Spaces…"));
                loadSpacesInCurrentTask(session);
            } catch (Exception error) {
                runOnUiThread(() -> {
                    showError(error.getMessage());
                    setAuthEnabled(true);
                });
            }
        });
    }

    private void loadSpaces(Session session) {
        network.execute(() -> loadSpacesInCurrentTask(session));
    }

    private void loadSpacesInCurrentTask(Session session) {
        try {
            Session restored = api.restoreSession(session);
            stateStore.saveSession(restored);
            List<Space> loaded = api.listSpaces(restored);
            runOnUiThread(() -> showSignedIn(restored, loaded));
        } catch (Exception error) {
            runOnUiThread(() -> {
                if (isUnauthorized(error)) {
                    stateStore.clear();
                    showSignedOut();
                    showError("Your session expired. Sign in again.");
                } else {
                    showError(error.getMessage());
                }
            });
        }
    }

    private void openSpace(Space space) {
        stateStore.saveSpace(space);
        Intent intent = new Intent(this, SpaceBrowserActivity.class);
        try {
            intent.putExtra(SpaceBrowserActivity.EXTRA_SPACE, space.toJson().toString());
        } catch (JSONException error) {
            showError("Could not open that Space.");
            return;
        }
        startActivity(intent);
    }

    private void signOut() {
        stateStore.clear();
        pendingEmail = null;
        email.setText("");
        code.setText("");
        showSignedOut();
    }

    private void showSignedOut() {
        subtitle.setText("Sign in to browse your Spaces.");
        email.setVisibility(View.VISIBLE);
        sendCode.setVisibility(View.VISIBLE);
        code.setVisibility(View.GONE);
        verifyCode.setVisibility(View.GONE);
        account.setVisibility(View.GONE);
        spacesList.setVisibility(View.GONE);
        signOut.setVisibility(View.GONE);
        showMessage("Sign in with your Supadrive email.");
        setAuthEnabled(true);
    }

    private void showLoading(String message) {
        email.setVisibility(View.GONE);
        sendCode.setVisibility(View.GONE);
        code.setVisibility(View.GONE);
        verifyCode.setVisibility(View.GONE);
        account.setVisibility(View.GONE);
        spacesList.setVisibility(View.GONE);
        signOut.setVisibility(View.GONE);
        showMessage(message);
    }

    private void showSignedIn(Session session, List<Space> loaded) {
        availableSpaces = new ArrayList<>(loaded);
        email.setVisibility(View.GONE);
        sendCode.setVisibility(View.GONE);
        code.setVisibility(View.GONE);
        verifyCode.setVisibility(View.GONE);
        account.setText(session.email);
        account.setVisibility(View.VISIBLE);
        spacesList.setVisibility(View.VISIBLE);
        signOut.setVisibility(View.VISIBLE);
        subtitle.setText("Choose a Space.");
        spacesList.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, availableSpaces));
        showMessage(availableSpaces.isEmpty() ? "No Spaces yet." : "");
    }

    private void setAuthEnabled(boolean enabled) {
        email.setEnabled(enabled);
        sendCode.setEnabled(enabled);
        code.setEnabled(enabled);
        verifyCode.setEnabled(enabled);
    }

    private void showError(String message) {
        status.setTextColor(Color.rgb(190, 35, 35));
        status.setText(message == null || message.isEmpty() ? "Supadrive could not complete that request." : message);
    }

    private void showMessage(String message) {
        status.setTextColor(Color.rgb(70, 70, 75));
        status.setText(message);
    }

    private static boolean isUnauthorized(Exception error) {
        String message = error.getMessage();
        return message != null && message.contains("(401)");
    }

    private TextView text(String value, int sp) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        return view;
    }

    private EditText input(String hint, int inputType) {
        EditText view = new EditText(this);
        view.setHint(hint);
        view.setInputType(inputType);
        view.setSingleLine(true);
        return view;
    }

    private Button button(String title) {
        Button view = new Button(this);
        view.setText(title);
        view.setAllCaps(false);
        return view;
    }

    private LinearLayout.LayoutParams margins(int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        params.setMargins(left, top, right, bottom);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
