package com.supadrive.android.documents;

import com.supadrive.android.documents.SupadriveManifest.Chunk;
import com.supadrive.android.documents.SupadriveManifest.FileEntry;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public final class RangePlanner {
    private RangePlanner() {}

    public static List<Segment> plan(FileEntry file, long offset, int requested) throws IOException {
        if (offset < 0 || requested < 0) {
            throw new IOException("Invalid file range");
        }
        long available = Math.max(0, file.size - offset);
        int length = (int) Math.min((long) requested, available);
        if (length == 0) {
            return Collections.emptyList();
        }
        if (file.chunks.isEmpty()) {
            if (file.key.isEmpty()) {
                throw new IOException("File object is unavailable");
            }
            return Collections.singletonList(new Segment(file.key, offset, 0, length));
        }

        List<Segment> result = new ArrayList<>();
        long position = offset;
        long end = offset + length;
        int destination = 0;
        while (position < end) {
            Chunk selected = null;
            for (Chunk chunk : file.chunks) {
                if (position >= chunk.offset && position < chunk.offset + chunk.length) {
                    selected = chunk;
                    break;
                }
            }
            if (selected == null || !selected.isAvailable() || selected.key.isEmpty()) {
                throw new IOException("Requested file data has not uploaded yet");
            }
            int count = (int) Math.min(end - position, selected.offset + selected.length - position);
            result.add(new Segment(selected.key, position - selected.offset, destination, count));
            position += count;
            destination += count;
        }
        return result;
    }

    public static final class Segment {
        public final String key;
        public final long objectOffset;
        public final int destinationOffset;
        public final int length;

        Segment(String key, long objectOffset, int destinationOffset, int length) {
            this.key = key;
            this.objectOffset = objectOffset;
            this.destinationOffset = destinationOffset;
            this.length = length;
        }
    }
}
