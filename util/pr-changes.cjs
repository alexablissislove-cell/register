const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

function runGit(args, cwd) {
    return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function getPrChanges(mergeBaseSha, headSha, cwd = process.cwd()) {
    const output = runGit(
        ["diff", "--name-status", "-z", mergeBaseSha, headSha],
        cwd
    );
    const entries = output.split("\0");
    const changedFiles = [];
    const deletedFiles = [];

    for (let i = 0; i < entries.length - 1;) {
        const status = entries[i++];
        let name = entries[i++];

        if (status.startsWith("R") || status.startsWith("C")) {
            name = entries[i++];
        }

        if (status === "D") {
            let data = "";

            if (name.startsWith("domains/")) {
                const content = runGit(
                    ["show", `${mergeBaseSha}:${name}`],
                    cwd
                );
                data = content
                    .split(/\r?\n/)
                    .map((line) => `-${line}`)
                    .join("\n");
            }

            deletedFiles.push({ name, data });
        } else {
            changedFiles.push(name);
        }
    }

    return { changedFiles, deletedFiles };
}

if (require.main === module) {
    const { PR_MERGE_BASE_SHA, PR_HEAD_SHA, GITHUB_ENV } = process.env;

    if (!PR_MERGE_BASE_SHA || !PR_HEAD_SHA || !GITHUB_ENV) {
        throw new Error(
            "PR_MERGE_BASE_SHA, PR_HEAD_SHA, and GITHUB_ENV are required"
        );
    }

    const changes = getPrChanges(PR_MERGE_BASE_SHA, PR_HEAD_SHA);
    fs.appendFileSync(
        GITHUB_ENV,
        `CHANGED_FILES=${JSON.stringify(changes.changedFiles)}\nDELETED_FILES=${JSON.stringify(changes.deletedFiles)}\n`
    );
}

module.exports = { getPrChanges };
