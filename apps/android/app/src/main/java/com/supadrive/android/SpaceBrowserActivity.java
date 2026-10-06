package com.supadrive.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.View;
import android.webkit.MimeTypeMap;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.supadrive.android.documents.SpaceContents;
import com.supadrive.android.model.SupadriveModels.FileSpaceSnapshot;
import com.supadrive.android.model.SupadriveModels.ItemMutation;
import com.supadrive.android.model.SupadriveModels.RemoteItem;
import com.supadrive.android.model.SupadriveModels.Session;
import com.supadrive.android.model.SupadriveModels.Space;
import com.supadrive.android.model.SupadriveModels.UploadGrant;
import com.supadrive.android.network.SupadriveApi;
import com.supadrive.android.network.SupadriveApi.StorageClient;
import com.supadrive.android.security.SecureStateStore;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class SpaceBrowserActivity extends Activity {
    static final String EXTRA_SPACE = "space";
    private static final int REQUEST_UPLOAD = 17;

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final SupadriveApi api = new SupadriveApi();
    private SecureStateStore stateStore;
    private Space space;
    private Session session;
    private FileSpaceSnapshot snapshot;
    private String folderID;
    private TextView title;
    private TextView status;
    private ListView list;
    private List<RemoteItem> visible = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        stateStore = new SecureStateStore(this);
        session = stateStore.loadSession();
        space = loadSpace();
        if (session == null || space == null) {
            finish();
            return;
        }
        buildView();
        refresh();
    }

    @Override
    protected void onDestroy() {
        network.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (folderID != null) {
            folderID = parentOf(folderID);
            render();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_UPLOAD || resultCode != RESULT_OK || data == null) {
            return;
        }
        List<Uri> uris = new ArrayList<>();
        if (data.getClipData() != null) {
            for (int index = 0; index < data.getClipData().getItemCount(); index++) {
                uris.add(data.getClipData().getItemAt(index).getUri());
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        for (Uri uri : uris) {
            upload(uri);
        }
    }

    private void buildView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(40), dp(20), dp(16));
        root.setBackgroundColor(Color.WHITE);

        title = text(space.fileSpaceName, 22);
        title.setTextColor(Color.rgb(20, 20, 22));
        root.addView(title, margins(0, 0, 0, dp(8)));

        status = text("Loading…", 14);
        status.setTextColor(Color.rgb(70, 70, 75));
        root.addView(status, margins(0, 0, 0, dp(12)));

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.addView(actionButton("Upload", ignored -> pickFiles()), actionParams());
        actions.addView(actionButton("New folder", ignored -> promptFolder()), actionParams());
        actions.addView(actionButton("Refresh", ignored -> refresh()), actionParams());
        root.addView(actions, margins(0, 0, 0, dp(12)));

        list = new ListView(this);
        LinearLayout.LayoutParams listParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1
        );
        root.addView(list, listParams);
        list.setOnItemClickListener((parent, view, position, id) -> {
            RemoteItem item = visible.get(position);
            if (item.isFolder()) {
                folderID = item.id;
                render();
            } else {
                openItem(item);
            }
        });

        setContentView(root);
    }

    private void refresh() {
        showStatus("Loading…");
        network.execute(() -> {
            try {
                FileSpaceSnapshot loaded = SpaceContents.load(api, session, space);
                runOnUiThread(() -> {
                    snapshot = loaded;
                    render();
                });
            } catch (Exception error) {
                runOnUiThread(() -> showError(error.getMessage()));
            }
        });
    }

    private void render() {
        if (snapshot == null) {
            return;
        }
        visible = snapshot.children(folderID);
        title.setText(folderID == null ? space.fileSpaceName : nameOf(folderID));
        List<String> labels = new ArrayList<>();
        for (RemoteItem item : visible) {
            if (item.isFolder()) {
                labels.add(item.name + " /");
            } else if ("uploading".equals(item.uploadStatus)) {
                labels.add(item.name + "  (uploading)");
            } else {
                labels.add(item.name);
            }
        }
        list.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, labels));
        showStatus(visible.isEmpty() ? "This folder is empty." : "");
    }

    private void pickFiles() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        startActivityForResult(intent, REQUEST_UPLOAD);
    }

    private void promptFolder() {
        EditText input = new EditText(this);
        input.setHint("Folder name");
        input.setSingleLine(true);
        new AlertDialog.Builder(this)
                .setTitle("New folder")
                .setView(input)
                .setPositiveButton("Create", (dialog, which) -> {
                    String name = input.getText().toString().trim();
                    if (!name.isEmpty()) {
                        createFolder(name);
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void createFolder(String name) {
        showStatus("Creating folder…");
        network.execute(() -> {
            try {
                api.createItem(
                        session,
                        space,
                        "folder",
                        folderID,
                        name,
                        null,
                        null,
                        idempotency("create-folder"),
                        currentRevision()
                );
                FileSpaceSnapshot loaded = SpaceContents.load(api, session, space);
                runOnUiThread(() -> {
                    snapshot = loaded;
                    render();
                });
            } catch (Exception error) {
                runOnUiThread(() -> showError(error.getMessage()));
            }
        });
    }

    private void upload(Uri uri) {
        showStatus("Uploading…");
        network.execute(() -> {
            File copy = null;
            try {
                String name = displayName(uri);
                copy = copyUri(uri, name);
                ItemMutation created = api.createItem(
                        session,
                        space,
                        "file",
                        folderID,
                        name,
                        mimeType(uri, name),
                        copy.length(),
                        idempotency("create-file"),
                        currentRevision()
                );
                UploadGrant grant = created.upload;
                if (grant == null) {
                    throw new IllegalStateException("Supadrive did not return an upload URL.");
                }
                runOnUiThread(this::refresh);
                api.upload(grant, copy);
                long revision = created.revision != null ? created.revision : currentRevision();
                api.finalizeUpload(session, space, grant.id, idempotency("finalize-file"), revision);
                FileSpaceSnapshot loaded = SpaceContents.load(api, session, space);
                runOnUiThread(() -> {
                    snapshot = loaded;
                    render();
                    showStatus("Uploaded " + name);
                });
            } catch (Exception error) {
                runOnUiThread(() -> showError(error.getMessage()));
            } finally {
                if (copy != null) {
                    //noinspection ResultOfMethodCallIgnored
                    copy.delete();
                }
            }
        });
    }

    private void openItem(RemoteItem item) {
        showStatus("Opening " + item.name + "…");
        network.execute(() -> {
            try {
                try {
                    String url = api.createItemLink(session, space, item.id);
                    runOnUiThread(() -> {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        showStatus("");
                    });
                    return;
                } catch (Exception ignored) {
                }
                if (item.objectKey.isEmpty()) {
                    throw new IllegalStateException("This file is not ready to open yet.");
                }
                File local = new File(getCacheDir(), "open-" + item.id.replaceAll("[^A-Za-z0-9._-]", "_") + "-" + item.name);
                StorageClient.relativeObjectPath(space.objectPrefix, item.objectKey);
                api.downloadToFile(
                        api.issueStorageGrant(session, space, "object", "download", StorageClient.relativeObjectPath(space.objectPrefix, item.objectKey)),
                        local
                );
                Uri uri = FileProvider.getUriForFile(this, "com.supadrive.android.files", local);
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(uri, item.contentType.isEmpty() ? "*/*" : item.contentType);
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    startActivity(Intent.createChooser(view, item.name));
                    showStatus("");
                });
            } catch (Exception error) {
                runOnUiThread(() -> showError(error.getMessage()));
            }
        });
    }

    private Space loadSpace() {
        String raw = getIntent().getStringExtra(EXTRA_SPACE);
        if (raw == null) {
            return stateStore.loadSpace();
        }
        try {
            return Space.fromJson(new JSONObject(raw));
        } catch (Exception error) {
            return stateStore.loadSpace();
        }
    }

    private long currentRevision() {
        return snapshot == null ? 0 : snapshot.revision;
    }

    private String parentOf(String itemID) {
        if (snapshot == null) {
            return null;
        }
        for (RemoteItem item : snapshot.items) {
            if (item.id.equals(itemID)) {
                return item.parentItemID;
            }
        }
        return null;
    }

    private String nameOf(String itemID) {
        if (snapshot == null) {
            return space.fileSpaceName;
        }
        for (RemoteItem item : snapshot.items) {
            if (item.id.equals(itemID)) {
                return item.name;
            }
        }
        return space.fileSpaceName;
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String value = cursor.getString(0);
                if (value != null && !value.isEmpty()) {
                    return value;
                }
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        return last == null ? "upload.bin" : last;
    }

    private String mimeType(Uri uri, String name) {
        String type = getContentResolver().getType(uri);
        if (type != null && !type.isEmpty()) {
            return type;
        }
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) {
            String found = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase());
            if (found != null) {
                return found;
            }
        }
        return "application/octet-stream";
    }

    private File copyUri(Uri uri, String name) throws Exception {
        File file = new File(getCacheDir(), "upload-" + UUID.randomUUID() + "-" + name.replace('/', '_'));
        try (InputStream input = getContentResolver().openInputStream(uri); FileOutputStream output = new FileOutputStream(file)) {
            if (input == null) {
                throw new IllegalStateException("Could not read the selected file.");
            }
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
        }
        return file;
    }

    private static String idempotency(String operation) {
        return "android-" + operation + "-" + UUID.randomUUID();
    }

    private Button actionButton(String title, View.OnClickListener listener) {
        Button button = new Button(this);
        button.setText(title);
        button.setAllCaps(false);
        button.setOnClickListener(listener);
        return button;
    }

    private LinearLayout.LayoutParams actionParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        params.setMargins(0, 0, dp(6), 0);
        return params;
    }

    private void showError(String message) {
        status.setTextColor(Color.rgb(190, 35, 35));
        status.setText(message == null || message.isEmpty() ? "Supadrive could not complete that request." : message);
        Toast.makeText(this, status.getText(), Toast.LENGTH_LONG).show();
    }

    private void showStatus(String message) {
        status.setTextColor(Color.rgb(70, 70, 75));
        status.setText(message);
    }

    private TextView text(String value, int sp) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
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
