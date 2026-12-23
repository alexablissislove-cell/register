import t from "ava";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "fs-extra";
import os from "node:os";
import path from "path";

import trustedUsers from "../util/trusted.json" with { type: "json" };

const require = createRequire(import.meta.url);
const { getPrChanges } = require("../util/pr-changes.cjs");

const requiredEnvVars = ["PR_AUTHOR", "PR_AUTHOR_ID"];

const trusted = trustedUsers.map((u) => u.id.toString());
const admins = trustedUsers.filter((u) => u.admin).map((u) => u.id.toString());

function getDomainData(subdomain) {
    try {
        const data = fs.readJsonSync(path.join(path.resolve("domains"), `${subdomain}.json`));
        return data;
    } catch (error) {
        throw new Error(`Failed to read JSON for ${subdomain}: ${error.message}`);
    }
}

t("Users can only update their own subdomains", (t) => {
    if (requiredEnvVars.every((v) => process.env[v])) {
        const changedFiles = JSON.parse(process.env.CHANGED_FILES);
        const deletedFiles = JSON.parse(process.env.DELETED_FILES);
        const prAuthor = process.env.PR_AUTHOR.toLowerCase();
        const prAuthorId = process.env.PR_AUTHOR_ID;

        const changedJSONFiles = changedFiles
            .filter((file) => file.startsWith("domains/"))
            .map((file) => path.basename(file));
        const deletedJSONFiles = deletedFiles
            .filter((file) => file.name.startsWith("domains/"))
            .map((file) => path.basename(file.name));

        if (!changedJSONFiles && !deletedFiles) return t.pass();
        if (process.env.PR_LABELS && process.env.PR_LABELS.includes("ci: bypass-owner-check")) return t.pass();

        changedJSONFiles.forEach((file) => {
            const subdomain = file.replace(/\.json$/, "");
            const data = getDomainData(subdomain);

            if (data.owner.username === "is-a-dev") {
                t.true(
                    admins.includes(prAuthorId),
                    `${subdomain}: ${prAuthor} is not authorized to update ${subdomain}.is-a.dev`
                );
            } else {
                t.true(
                    data.owner.username.toLowerCase() === prAuthor || trusted.includes(prAuthorId),
                    `${file}: ${prAuthor} is not authorized to update ${subdomain}.is-a.dev`
                );
            }
        });

        deletedJSONFiles.forEach((file) => {
            const subdomain = file.replace(/\.json$/, "");
            const data = JSON.parse(
                deletedFiles
                    .find((f) => f.name === `domains/${file}`)
                    .data.split("\n")
                    .filter((line) => line.startsWith("-") && !line.startsWith("---"))
                    .map((line) => line.substring(1))
                    .join("\n")
            );

            if (data.owner.username === "is-a-dev") {
                t.true(
                    admins.includes(prAuthorId),
                    `${subdomain}: ${prAuthor} is not authorized to delete ${subdomain}.is-a.dev`
                );
            } else {
                t.true(
                    data.owner.username.toLowerCase() === prAuthor || trusted.includes(prAuthorId),
                    `${file}: ${prAuthor} is not authorized to delete ${subdomain}.is-a.dev`
                );
            }
        });
    }

    t.pass();
});

t("PR changed-file inputs stay pinned when the branch advances", (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pr-changes-"));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const writeFile = (filename, contents) => {
        const filepath = path.join(cwd, filename);
        fs.ensureDirSync(path.dirname(filepath));
        fs.writeFileSync(filepath, contents);
    };
    const commit = (message) => {
        git("add", "--all");
        git("commit", "-m", message);
        return git("rev-parse", "HEAD");
    };

    try {
        git("init", "-q");
        git("config", "user.name", "Test User");
        git("config", "user.email", "test@example.com");

        const removedDomain = JSON.stringify(
            { owner: { username: "old-owner" }, records: { CNAME: "example.com" } },
            null,
            2
        );
        writeFile("domains/edited.json", '{"owner":{"username":"test-user"},"records":{"A":["1.1.1.1"]}}\n');
        writeFile("domains/removed.json", `${removedDomain}\n`);
        writeFile("domains/renamed.json", '{"owner":{"username":"test-user"},"records":{"A":["2.2.2.2"]}}\n');
        writeFile("dnsconfig.js", "const version = 1;\n");
        const mergeBaseSha = commit("base");

        writeFile("domains/edited.json", '{"owner":{"username":"test-user"},"records":{"A":["8.8.8.8"]}}\n');
        writeFile("domains/added.json", '{"owner":{"username":"test-user"},"records":{"A":["9.9.9.9"]}}\n');
        fs.moveSync(path.join(cwd, "domains/renamed.json"), path.join(cwd, "domains/renamed-new.json"));
        fs.removeSync(path.join(cwd, "domains/removed.json"));
        writeFile("dnsconfig.js", "const version = 2;\n");
        const eventHeadSha = commit("event head");

        writeFile("domains/later.json", '{"owner":{"username":"test-user"},"records":{"A":["4.4.4.4"]}}\n');
        commit("later PR update");

        const changes = getPrChanges(mergeBaseSha, eventHeadSha, cwd);
        t.deepEqual(changes.changedFiles.sort(), [
            "dnsconfig.js",
            "domains/added.json",
            "domains/edited.json",
            "domains/renamed-new.json"
        ]);
        t.deepEqual(
            changes.deletedFiles.map((file) => file.name),
            ["domains/removed.json"]
        );

        const restoredDeletedJson = changes.deletedFiles[0].data
            .split("\n")
            .filter((line) => line.startsWith("-") && !line.startsWith("---"))
            .map((line) => line.substring(1))
            .join("\n");
        t.deepEqual(JSON.parse(restoredDeletedJson), JSON.parse(removedDomain));
    } finally {
        fs.removeSync(cwd);
    }
});
