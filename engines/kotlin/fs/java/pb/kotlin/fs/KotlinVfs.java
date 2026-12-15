package pb.kotlin.fs;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;

import org.graalvm.webimage.api.JS;
import org.graalvm.webimage.api.JSNumber;
import org.graalvm.webimage.api.JSObject;
import org.graalvm.webimage.api.JSString;

/**
 * Thin JS <-> Jimfs bridge for GraalVM Web Image (WasmGC).
 *
 * Web Image already installs a Jimfs-backed default NIO FileSystem ("NIVFS")
 * and delegates java.io.File, FileInputStream, FileOutputStream, RandomAccessFile,
 * and java.util.zip.ZipFile (STORED entries) to it. This class syncs preloaded
 * files from globalThis.__pbKotlinFs into Jimfs before compilation, and exports
 * generated files back to JavaScript afterwards using packed big-endian int32
 * words (4 bytes per WasmGC boundary crossing).
 */
public final class KotlinVfs {

    private KotlinVfs() {
    }

    @JS.Coerce
    @JS("return typeof globalThis.__pbKotlinFs === 'object' && globalThis.__pbKotlinFs !== null;")
    public static native boolean hasHostBridge();

    @JS("return globalThis.__pbKotlinFs.dirPaths();")
    private static native JSObject hostDirPaths();

    @JS("return globalThis.__pbKotlinFs.filePaths();")
    private static native JSObject hostFilePaths();

    @JS.Coerce
    @JS(args = {"path"}, value = "return globalThis.__pbKotlinFs.fileSize(path);")
    private static native int hostFileSize(String path);

    @JS.Coerce
    @JS(args = {"path", "dstWords"}, value = "globalThis.__pbKotlinFs.readFileWords(path, dstWords);")
    private static native void hostReadFileWords(String path, int[] dstWords);

    @JS("globalThis.__pbKotlinFs.clearOutputs();")
    public static native void clearHostOutputs();

    @JS.Coerce
    @JS(args = {"path", "byteLen", "srcWords"}, value = "globalThis.__pbKotlinFs.writeOutputWords(path, byteLen, srcWords);")
    private static native void hostWriteOutputWords(String path, int byteLen, int[] srcWords);

    /**
     * Populate Web Image's Jimfs filesystem with all directories and files
     * staged on globalThis.__pbKotlinFs.
     *
     * @return number of files synced from the host
     */
    public static int syncFromHost() throws IOException {
        if (!hasHostBridge()) {
            throw new IllegalStateException("globalThis.__pbKotlinFs is not installed");
        }

        JSObject dirs = hostDirPaths();
        int dirCount = ((JSNumber) dirs.get("length")).asInt();
        for (int i = 0; i < dirCount; i++) {
            String dirPath = ((JSString) dirs.get(i)).asString();
            Files.createDirectories(Path.of(dirPath));
        }

        JSObject files = hostFilePaths();
        int fileCount = ((JSNumber) files.get("length")).asInt();
        for (int i = 0; i < fileCount; i++) {
            String filePath = ((JSString) files.get(i)).asString();
            int byteLen = hostFileSize(filePath);
            if (byteLen < 0) {
                throw new IOException("Host reported missing file: " + filePath);
            }
            byte[] bytes = readBytesFromHost(filePath, byteLen);
            Path target = Path.of(filePath);
            Path parent = target.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            Files.write(target, bytes);
        }
        return fileCount;
    }

    /** Export a single file from Jimfs back to globalThis.__pbKotlinFs. */
    public static void exportFile(Path path) throws IOException {
        if (!hasHostBridge()) {
            throw new IllegalStateException("globalThis.__pbKotlinFs is not installed");
        }
        byte[] bytes = Files.readAllBytes(path);
        int[] words = packBytesToInt32(bytes);
        hostWriteOutputWords(path.toAbsolutePath().normalize().toString(), bytes.length, words);
    }

    /**
     * Recursively export every regular file under dirPath in Jimfs back to
     * globalThis.__pbKotlinFs.
     *
     * @return number of files exported
     */
    public static int exportTree(Path dirPath) throws IOException {
        if (!hasHostBridge()) {
            throw new IllegalStateException("globalThis.__pbKotlinFs is not installed");
        }
        if (!Files.exists(dirPath)) {
            return 0;
        }
        List<Path> regularFiles = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(dirPath)) {
            walk.filter(Files::isRegularFile).forEach(regularFiles::add);
        }
        regularFiles.sort(Comparator.comparing(Path::toString));
        for (Path file : regularFiles) {
            exportFile(file);
        }
        return regularFiles.size();
    }

    /** Recursively delete a file or directory tree in Jimfs if it exists. */
    public static void deleteTree(Path root) throws IOException {
        if (!Files.exists(root)) {
            return;
        }
        List<Path> paths = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(root)) {
            walk.forEach(paths::add);
        }
        paths.sort(Comparator.reverseOrder());
        for (Path p : paths) {
            Files.deleteIfExists(p);
        }
    }

    private static byte[] readBytesFromHost(String filePath, int byteLen) {
        if (byteLen == 0) {
            return new byte[0];
        }
        int wordCount = (byteLen + 3) >>> 2;
        int[] words = new int[wordCount];
        hostReadFileWords(filePath, words);
        return unpackInt32ToBytes(words, byteLen);
    }

    static int[] packBytesToInt32(byte[] bytes) {
        int byteLen = bytes.length;
        int wordCount = (byteLen + 3) >>> 2;
        int[] words = new int[wordCount];
        for (int i = 0; i < wordCount; i++) {
            int off = i << 2;
            int b0 = (off < byteLen) ? (bytes[off] & 0xFF) : 0;
            int b1 = (off + 1 < byteLen) ? (bytes[off + 1] & 0xFF) : 0;
            int b2 = (off + 2 < byteLen) ? (bytes[off + 2] & 0xFF) : 0;
            int b3 = (off + 3 < byteLen) ? (bytes[off + 3] & 0xFF) : 0;
            words[i] = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
        }
        return words;
    }

    static byte[] unpackInt32ToBytes(int[] words, int byteLen) {
        byte[] out = new byte[byteLen];
        int wordCount = (byteLen + 3) >>> 2;
        for (int i = 0; i < wordCount; i++) {
            int w = words[i];
            int off = i << 2;
            if (off < byteLen) {
                out[off] = (byte) (w >>> 24);
            }
            if (off + 1 < byteLen) {
                out[off + 1] = (byte) (w >>> 16);
            }
            if (off + 2 < byteLen) {
                out[off + 2] = (byte) (w >>> 8);
            }
            if (off + 3 < byteLen) {
                out[off + 3] = (byte) w;
            }
        }
        return out;
    }
}
