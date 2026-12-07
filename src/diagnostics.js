(function (root) {
    'use strict';

    const MAX_ENTRIES = 30;
    const entries = [];

    /**
     * Extracts a compact, non-sensitive error description from an Error or value.
     */
    function describeError(err) {
        if (!err) return '';
        if (typeof err === 'string') return err.slice(0, 240);
        const name = err.name ? String(err.name) : 'Error';
        const msg = err.message ? String(err.message) : String(err);
        return `${name}: ${msg}`.slice(0, 240);
    }

    /**
     * Records a lightweight in-memory diagnostic event into the bounded ring buffer.
     * Never throws and never persists to disk.
     */
    function record(scope, message, err) {
        try {
            const entry = {
                ts: new Date().toISOString(),
                scope: String(scope || 'general').slice(0, 48),
                message: String(message || '').slice(0, 200),
                detail: describeError(err)
            };
            entries.push(entry);
            if (entries.length > MAX_ENTRIES) {
                entries.splice(0, entries.length - MAX_ENTRIES);
            }
            return entry;
        } catch (_e) {
            return null;
        }
    }

    /**
     * Returns a shallow copy of buffered diagnostic events.
     */
    function getEntries() {
        return entries.map((e) => ({ ...e }));
    }

    /**
     * Clears the in-memory ring buffer.
     */
    function clear() {
        entries.length = 0;
    }

    /**
     * Formats a shareable plain-text diagnostics report without any full API keys or secrets.
     * Callers may pass masked last-8 key suffixes (`...XXXXXXXX`) in `meta.apiRequests`.
     */
    function formatReport(meta = {}) {
        const lines = [
            '=== Fix YouTube Subtitles Diagnostics ===',
            `Time: ${new Date().toISOString()}`,
            `Version: ${meta.version || 'unknown'}`,
            `Browser: ${meta.userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown')}`,
            `Video ID: ${meta.videoId || 'none'}`,
            `Languages: source=${meta.sourceLang || '-'} target=${meta.targetLang || '-'} resolved=${meta.resolvedLang || '-'}`,
            `Mode: ${meta.subtitleMode || '-'} | Dual=${Boolean(meta.dualEnabled)} | AI=${Boolean(meta.activeUsingAi)} | Dub=${Boolean(meta.voiceDubEnabled)}`,
            `Cues: ${Number.isFinite(meta.lineCount) ? meta.lineCount : 0} | Visible=${Boolean(meta.visible)} | Generating=${Boolean(meta.isGenerating)}`,
            `Channel Rule: ${meta.channelRule || 'default'} (${meta.channelKey || '-'})`,
            `TTS Backend: ${meta.ttsBackend || 'n/a'}`,
            meta.aiSpeakerHints ? `AI Speaker Hints: ${meta.aiSpeakerHints}` : null,
            meta.aiSpeakerRoster ? `AI Speaker Roster: ${meta.aiSpeakerRoster}` : null,
            meta.multiSpeakerMap ? `Multi-Speaker Map: ${meta.multiSpeakerMap}` : null
        ].filter((line) => line !== null);

        if (Array.isArray(meta.speakerAssignments) && meta.speakerAssignments.length > 0) {
            lines.push(`Recent Voice Assignments (${meta.speakerAssignments.length}):`);
            for (const row of meta.speakerAssignments) {
                lines.push(`  ${row}`);
            }
        }

        if (Array.isArray(meta.apiRequests) && meta.apiRequests.length > 0) {
            lines.push(`API Requests (${meta.apiRequests.length}):`);
            for (const row of meta.apiRequests) {
                lines.push(`  ${row}`);
            }
        }

        const list = Array.isArray(meta.entries) ? meta.entries : entries;
        if (list.length === 0) {
            lines.push('Recent Events: (none)');
        } else {
            lines.push(`Recent Events (${list.length}):`);
            for (const item of list) {
                const detailPart = item.detail ? ` — ${item.detail}` : '';
                lines.push(`  [${item.ts}] [${item.scope}] ${item.message}${detailPart}`);
            }
        }
        return lines.join('\n');
    }

    const api = {
        MAX_ENTRIES,
        record,
        getEntries,
        clear,
        formatReport
    };

    root.FixYtSubDiagnostics = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
