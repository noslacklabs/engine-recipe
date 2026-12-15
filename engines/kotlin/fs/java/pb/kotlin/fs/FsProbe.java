package pb.kotlin.fs;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Web Image FS probe exercising:
 *   (a) reading a preloaded file (via java.nio.file.Files and java.io.FileInputStream)
 *   (b) listing a folder (via java.io.File.list and java.nio.file.Files.list)
 *   (c) opening a preloaded STORED zip with java.util.zip.ZipFile and reading text + binary entries
 *   (d) writing text and binary files into Jimfs and exporting them back to JavaScript
 */
public final class FsProbe {

    private static byte[] readStreamFully(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) {
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    public static void main(String[] args) throws Exception {
        boolean plainReadAllBytes = args.length > 0 && "--plain-read-all-bytes".equals(args[0]);
        int synced = KotlinVfs.syncFromHost();
        KotlinVfs.clearHostOutputs();

        // (a) Read a preloaded file via both NIO and FileInputStream
        Path helloPath = Path.of("/work/hello.txt");
        String nioText = Files.readString(helloPath, StandardCharsets.UTF_8);
        String fisText;
        try (FileInputStream fis = new FileInputStream(helloPath.toFile())) {
            byte[] fisBytes = plainReadAllBytes ? fis.readAllBytes() : readStreamFully(fis);
            fisText = new String(fisBytes, StandardCharsets.UTF_8);
        }
        if (!nioText.equals(fisText)) {
            throw new AssertionError("NIO vs FileInputStream mismatch: " + nioText + " != " + fisText);
        }

        // (b) List a folder via both java.io.File.list() and Files.list()
        File folder = new File("/work/folder");
        String[] ioEntries = folder.list();
        if (ioEntries == null) {
            throw new AssertionError("File.list() returned null for /work/folder");
        }
        Arrays.sort(ioEntries);

        List<String> nioEntries = new ArrayList<>();
        try (var stream = Files.list(folder.toPath())) {
            stream.forEach(p -> nioEntries.add(p.getFileName().toString()));
        }
        Collections.sort(nioEntries);
        if (!Arrays.asList(ioEntries).equals(nioEntries)) {
            throw new AssertionError("File.list() vs Files.list() mismatch: " + Arrays.toString(ioEntries) + " != " + nioEntries);
        }

        // (c) Open a preloaded STORED zip with java.util.zip.ZipFile and read entries
        String zipText;
        byte[] zipBin;
        List<String> zipNames = new ArrayList<>();
        try (ZipFile zipFile = new ZipFile(new File("/work/archive.zip"))) {
            var entries = zipFile.entries();
            while (entries.hasMoreElements()) {
                zipNames.add(entries.nextElement().getName());
            }
            Collections.sort(zipNames);

            ZipEntry textEntry = zipFile.getEntry("dir/message.txt");
            if (textEntry == null) {
                throw new AssertionError("Missing zip entry dir/message.txt");
            }
            try (InputStream is = zipFile.getInputStream(textEntry)) {
                zipText = new String(readStreamFully(is), StandardCharsets.UTF_8);
            }

            ZipEntry binEntry = zipFile.getEntry("bin/data.bin");
            if (binEntry == null) {
                throw new AssertionError("Missing zip entry bin/data.bin");
            }
            try (InputStream is = zipFile.getInputStream(binEntry)) {
                zipBin = readStreamFully(is);
            }
        }

        // (d) Write output files (text via NIO, binary via FileOutputStream) and export back to JS
        Path outDir = Path.of("/out");
        Files.createDirectories(outDir);

        String summary = "synced=" + synced
                + "\nhello=" + nioText
                + "\nfolder=" + String.join(",", nioEntries)
                + "\nzipEntries=" + String.join(",", zipNames)
                + "\nzipText=" + zipText
                + "\nzipBinLen=" + zipBin.length
                + "\n";
        Files.writeString(outDir.resolve("result.txt"), summary, StandardCharsets.UTF_8);

        // Echo zipBin bytes XORed with 0x5A via FileOutputStream to verify full 0x00..0xFF binary round-trip
        byte[] outBin = new byte[zipBin.length];
        for (int i = 0; i < zipBin.length; i++) {
            outBin[i] = (byte) (zipBin[i] ^ 0x5A);
        }
        try (FileOutputStream fos = new FileOutputStream(outDir.resolve("output.bin").toFile())) {
            fos.write(outBin);
        }

        int exported = KotlinVfs.exportTree(outDir);
        System.out.println("FS_PROBE_OK synced=" + synced + " exported=" + exported);
    }
}
