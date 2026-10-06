package com.supadrive.android.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import com.supadrive.android.documents.SupadriveManifest.Chunk;
import com.supadrive.android.documents.SupadriveManifest.FileEntry;

import org.junit.Test;

import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public final class RangePlannerTest {
    @Test
    public void plansDirectObjectRange() throws Exception {
        FileEntry file = new FileEntry("file-a", "movie.mov", 2_000, "", "video/quicktime", "prefix/movie.mov", Collections.emptyList());

        List<RangePlanner.Segment> result = RangePlanner.plan(file, 500, 800);

        assertEquals(1, result.size());
        assertEquals("prefix/movie.mov", result.get(0).key);
        assertEquals(500, result.get(0).objectOffset);
        assertEquals(800, result.get(0).length);
    }

    @Test
    public void plansAcrossChunkBoundaries() throws Exception {
        FileEntry file = new FileEntry(
                "movie.mov",
                "movie.mov",
                12,
                "",
                "video/quicktime",
                "",
                Arrays.asList(
                        new Chunk(0, 0, 6, "prefix/movie.chunk-0", "available"),
                        new Chunk(1, 6, 6, "prefix/movie.chunk-1", "available")
                )
        );

        List<RangePlanner.Segment> result = RangePlanner.plan(file, 4, 6);

        assertEquals(2, result.size());
        assertEquals(4, result.get(0).objectOffset);
        assertEquals(2, result.get(0).length);
        assertEquals(0, result.get(0).destinationOffset);
        assertEquals(0, result.get(1).objectOffset);
        assertEquals(4, result.get(1).length);
        assertEquals(2, result.get(1).destinationOffset);
    }

    @Test
    public void refusesUnavailableChunk() {
        FileEntry file = new FileEntry(
                "movie.mov",
                "movie.mov",
                6,
                "",
                "video/quicktime",
                "",
                Collections.singletonList(new Chunk(0, 0, 6, "prefix/movie.chunk-0", "uploading"))
        );

        assertThrows(IOException.class, () -> RangePlanner.plan(file, 0, 6));
    }
}
