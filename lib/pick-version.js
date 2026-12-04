import * as core from '@actions/core';
import * as https from 'https';
import * as semver from 'semver';
var Stage;
(function (Stage) {
    Stage["latest"] = "ReleasedAndBlessed";
    Stage["preview"] = "EarlyAccessPreview";
    Stage["_released"] = "Released";
})(Stage || (Stage = {}));
const agent = new https.Agent({ proxyEnv: process.env });
export default async function pickVersion(spec) {
    spec = spec.trim();
    let versions = await fetchVersions();
    let range = semver.validRange(spec, true);
    let selected;
    if (range) {
        selected = versions.find(v => semver.satisfies(v.version, range, true));
    }
    else {
        let stage = spec == 'latest'
            ? Stage.latest
            : spec == 'preview'
                ? Stage.preview
                : null;
        if (!stage) {
            throw new Error(`Invalid release label: '${spec}'. Valid labels are 'latest' and 'preview'.`);
        }
        selected = versions.find(v => v.stage === stage);
    }
    if (!selected) {
        throw new Error(`No valid versions could be found for '${spec}'.`);
    }
    return selected;
}
async function fetchVersions() {
    const tools = (await getNuGetToolsJsonWithRetries('https://dist.nuget.org/tools.json'))['nuget.exe'];
    return tools.map(v => {
        return {
            ...v,
            uploaded: new Date(v.uploaded)
        };
    });
}
async function getNuGetToolsJsonWithRetries(urlString) {
    let lastError;
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            return await getNuGetToolsJson(urlString);
        }
        catch (error) {
            lastError = error;
        }
    }
    throw lastError;
}
function getNuGetToolsJson(urlString) {
    core.info(`HTTPS_PROXY: ${process.env.HTTPS_PROXY}`);
    core.info(`NODE_USE_ENV_PROXY: ${process.env.NODE_USE_ENV_PROXY}`);
    core.info(`NODE VERSION: ${process.version}`);
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        let settled = false;
        let timedOut = false;
        const finishReject = (error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timeout);
            reject(error);
        };
        const finishResolve = (value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timeout);
            resolve(value);
        };
        const signal = AbortSignal.timeout(30_000);
        const rejectRequestError = (error) => {
            finishReject(timedOut || signal.aborted
                ? new Error(`Request to ${urlString} timed out after 30 seconds.`, { cause: error })
                : error);
        };
        const request = https.get(url, {
            agent,
            signal,
            minVersion: 'TLSv1.2',
            maxVersion: 'TLSv1.2'
        }, response => {
            response.on('error', rejectRequestError);
            response.on('aborted', () => {
                finishReject(new Error(`Response aborted from ${urlString}.`));
            });
            if (response.statusCode === undefined ||
                response.statusCode < 200 ||
                response.statusCode >= 300) {
                response.resume();
                finishReject(new Error(`Failed to fetch NuGet tools metadata from ${urlString}.`));
                return;
            }
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => {
                body += chunk;
            });
            response.on('end', () => {
                try {
                    const parsed = JSON.parse(body);
                    finishResolve(parsed || { 'nuget.exe': [] });
                }
                catch {
                    finishReject(new Error(`Failed to parse NuGet tools metadata from ${urlString}.`));
                }
            });
        });
        request.on('error', rejectRequestError);
        const timeout = setTimeout(() => {
            timedOut = true;
            const error = new Error(`Request to ${urlString} timed out after 30 seconds.`);
            request.destroy(error);
            finishReject(error);
        }, 30_000);
    });
}
