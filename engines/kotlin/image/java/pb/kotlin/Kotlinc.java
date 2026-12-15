package pb.kotlin;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

import org.graalvm.webimage.api.JS;
import org.graalvm.webimage.api.JSBoolean;
import org.graalvm.webimage.api.JSNumber;
import org.graalvm.webimage.api.JSObject;
import org.graalvm.webimage.api.JSString;
import org.jetbrains.kotlin.cli.common.ExitCode;
import org.jetbrains.kotlin.cli.js.KotlinWasmCompiler;

import pb.kotlin.fs.KotlinVfs;

/**
 * Entry point of the kotlinc Web Image (E14).
 *
 * Supports two modes:
 * - One-shot (default): syncs preloaded inputs, runs kotlinc invocations separated by "--then",
 *   exports /out, and calls System.exit(code) on non-zero exit.
 * - Resident ("--resident"): syncs /klib/stdlib once at startup, registers a JS-callable
 *   Function<JSObject, JSObject> at globalThis.__pbKotlinResident, and per call clears
 *   /src, /work, /out, writes the source, runs the steps without System.exit, exports /out,
 *   and returns { exitCode, stderr, crashed }.
 */
public final class Kotlinc {
    private Kotlinc() {
    }

    @JS(args = {"fn"}, value = "globalThis.__pbKotlinResident = fn;")
    private static native void registerResident(Function<JSObject, JSObject> fn);

    /**
     * Public SAM handler exported to JS via Web Image's WasmGC SAM metadata so JS can
     * invoke resident compilation repeatedly on the already-synced Jimfs stdlib.
     */
    public static final class ResidentCompiler implements Function<JSObject, JSObject> {
        @Override
        public JSObject apply(JSObject req) {
            JSObject res = JSObject.create();
            if (req == null) {
                res.set("exitCode", JSNumber.of(0));
                res.set("stderr", JSString.of(""));
                res.set("crashed", JSBoolean.of(false));
                return res;
            }
            int code = 1;
            boolean crashed = false;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            try {
                String fileName = ((JSString) req.get("fileName")).asString();
                if (!"Main.kt".equals(fileName) && !"main.kt".equals(fileName)) {
                    res.set("exitCode", JSNumber.of(1));
                    res.set("stderr", JSString.of("error: invalid source file name (expected Main.kt or main.kt)"));
                    res.set("crashed", JSBoolean.of(false));
                    return res;
                }
                String source = ((JSString) req.get("source")).asString();
                JSObject jsArgs = (JSObject) req.get("args");
                int argLen = ((JSNumber) jsArgs.get("length")).asInt();
                String[] cliArgs = new String[argLen];
                for (int i = 0; i < argLen; i++) {
                    cliArgs[i] = ((JSString) jsArgs.get(i)).asString();
                }

                Path srcDir = Path.of("/src");
                Path workDir = Path.of("/work");
                Path outDir = Path.of("/out");
                KotlinVfs.deleteTree(srcDir);
                KotlinVfs.deleteTree(workDir);
                KotlinVfs.deleteTree(outDir);
                Files.createDirectories(srcDir);
                Files.createDirectories(workDir);
                Files.createDirectories(outDir);
                Files.writeString(srcDir.resolve(fileName), source, StandardCharsets.UTF_8);

                boolean bridge = KotlinVfs.hasHostBridge();
                if (bridge) {
                    KotlinVfs.clearHostOutputs();
                }

                code = 0;
                try (PrintStream errStream = new PrintStream(baos, true, StandardCharsets.UTF_8)) {
                    for (List<String> step : split(cliArgs)) {
                        ExitCode exit = new KotlinWasmCompiler().exec(errStream, step.toArray(new String[0]));
                        if (exit != ExitCode.OK) {
                            code = exit.getCode();
                            break;
                        }
                    }
                    errStream.flush();
                }

                if (code == 0 && bridge && Files.isDirectory(outDir)) {
                    KotlinVfs.exportTree(outDir);
                }
            } catch (Throwable t) {
                code = 1;
                crashed = true;
                try (PrintStream ps = new PrintStream(baos, true, StandardCharsets.UTF_8)) {
                    ps.println("Exception in thread \"main\" " + t);
                    ps.flush();
                }
            }
            System.out.flush();
            System.err.flush();
            res.set("exitCode", JSNumber.of(code));
            res.set("stderr", JSString.of(baos.toString(StandardCharsets.UTF_8)));
            res.set("crashed", JSBoolean.of(crashed));
            return res;
        }
    }

    public static void main(String[] args) throws Exception {
        boolean bridge = KotlinVfs.hasHostBridge();
        if (bridge) {
            KotlinVfs.syncFromHost();
        }
        if (args.length >= 1 && "--resident".equals(args[0])) {
            ResidentCompiler resident = new ResidentCompiler();
            // Keep ResidentCompiler.apply(JSObject) reachable in closed-world analysis without compiling on startup.
            if (args.length > 1 && "--warmup-noop".equals(args[1])) {
                resident.apply(null);
            }
            registerResident(resident);
            return;
        }
        int code = 0;
        for (List<String> step : split(args)) {
            ExitCode exit = new KotlinWasmCompiler().exec(System.err, step.toArray(new String[0]));
            if (exit != ExitCode.OK) {
                code = exit.getCode();
                break;
            }
        }
        Path out = Path.of("/out");
        if (bridge && Files.isDirectory(out)) {
            KotlinVfs.exportTree(out);
        }
        System.out.flush();
        System.err.flush();
        if (code != 0) {
            System.exit(code);
        }
    }

    private static List<List<String>> split(String[] args) {
        List<List<String>> steps = new ArrayList<>();
        List<String> current = new ArrayList<>();
        for (String arg : args) {
            if (arg.equals("--then")) {
                steps.add(current);
                current = new ArrayList<>();
            } else {
                current.add(arg);
            }
        }
        steps.add(current);
        return steps;
    }
}
