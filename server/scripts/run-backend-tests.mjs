import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const tsxLoader = require.resolve("tsx");
const tsxCli = join(dirname(tsxLoader), "cli.mjs");
const secureIntegrationTests = new Set([
    "src/routes/orders.idempotency.integration.test.ts",
    "src/routes/order-transitions.integration.test.ts",
    "src/routes/payment-journey.integration.test.ts",
    "src/services/razorpayPayment.integration.test.ts",
]);

function discoverTests(directory, extension, found = []) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const absolutePath = join(directory, entry.name);
        if (entry.isDirectory()) {
            discoverTests(absolutePath, extension, found);
        } else if (entry.isFile() && entry.name.endsWith(extension)) {
            found.push(absolutePath);
        }
    }
    return found;
}

const testFiles = [
    ...discoverTests(join(serverRoot, "src"), ".test.ts"),
    ...discoverTests(join(serverRoot, "scripts"), ".test.mjs"),
].filter((absolutePath) => {
    const pathFromServer = relative(serverRoot, absolutePath).split(sep).join("/");
    return !secureIntegrationTests.has(pathFromServer);
})
    .sort();

if (testFiles.length === 0) {
    console.error("No ordinary backend tests were discovered.");
    process.exit(1);
}

console.log(`Running ${testFiles.length} ordinary backend test files.`);
console.log("Security-gated MongoDB integration suites use their dedicated PowerShell wrappers.");

const result = spawnSync(
    process.execPath,
    [tsxCli, "--test", ...testFiles],
    { cwd: serverRoot, stdio: "inherit" }
);

if (result.error) {
    console.error(`Unable to start the backend test runner: ${result.error.message}`);
    process.exit(1);
}
process.exit(result.status ?? 1);
