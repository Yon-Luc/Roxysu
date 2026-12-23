import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { patchSettings, type SettingsPayload } from "../../../lib/api";
import { pageSectionDomId } from "../../../lib/pageSections";
import { useAppDict, t } from "../../../lib/i18n";
import { pathSourceLabel } from "../../../lib/settingsLabels";

export function BeatmapsDownloadFolderSection({
  data,
}: {
  data: SettingsPayload;
}) {
  const queryClient = useQueryClient();
  const { dict } = useAppDict();
  const download = data.paths.beatmapsDownload;
  const [draft, setDraft] = useState(download.beatmapsDownloadPath ?? "");

  useEffect(() => {
    setDraft(download.beatmapsDownloadPath ?? "");
  }, [download.beatmapsDownloadPath]);

  const pathMut = useMutation({
    mutationFn: (beatmapsDownloadPath: string | null) =>
      patchSettings({ beatmapsDownloadPath }),
    onSuccess: (next) => {
      if ("error" in next) return;
      queryClient.setQueryData(["settings"], next);
      setDraft(next.paths.beatmapsDownload.beatmapsDownloadPath ?? "");
      void queryClient.invalidateQueries({
        queryKey: ["mirrors", "download-dir"],
      });
    },
  });

  const dirty =
    (draft.trim() || null) !== (download.beatmapsDownloadPath ?? null);
  const envWins = download.source === "env";

  return (
    <section
      id={pageSectionDomId("beatmaps-download-folder")}
      className="rx-panel scroll-mt-6 p-5"
    >
      <h2 className="text-sm font-bold text-ink">
        {dict?.settings.beatmapsDownloadFolder ?? "Download folder"}
      </h2>
      {dict?.settings.beatmapsDownloadFolderDesc ? (
        <p className="mt-1 text-sm text-muted">
          {dict.settings.beatmapsDownloadFolderDesc}
        </p>
      ) : (
        <p className="mt-1 text-sm text-muted">
          Folder where downloaded beatmap <span className="font-mono">.osz</span>{" "}
          files are saved. Override when you want them somewhere other than the
          default Downloads folder.
        </p>
      )}

      <label className="mt-4 block">
        <span className="text-xs font-semibold uppercase tracking-wide text-faint">
          {dict?.settings.customPath}
        </span>
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={download.resolvedBeatmapsDownloadPath}
          disabled={pathMut.isPending || envWins}
          className="mt-1.5 w-full rounded-xl border border-line bg-elevated/50 px-3 py-2 font-mono text-sm text-ink placeholder:text-faint focus:border-accent focus:outline-none disabled:opacity-60"
          spellCheck={false}
          autoComplete="off"
        />
      </label>

      <div className="mt-3 space-y-1 text-sm text-muted">
        <p>
          {(() => {
            const parts = t(dict?.settings.usingPath, {
              path: "⟦PATH⟧",
              source: pathSourceLabel(dict, download.source),
            }).split("⟦PATH⟧");
            return (
              <>
                {parts[0]}
                <span className="font-mono text-ink">
                  {download.resolvedBeatmapsDownloadPath}
                </span>
                {parts[1]}
              </>
            );
          })()}
        </p>
        <p className="text-xs">
          {download.exists
            ? (dict?.settings.pathStatus.dirFound ?? "Directory found")
            : (dict?.settings.pathStatus.dirWillCreate ??
              "Directory not found — it will be created on save")}
        </p>
        {envWins ? (
          <p className="text-xs text-warning/90">
            {dict?.settings.beatmapsDownloadEnvWins ??
              "BEATMAPS_DOWNLOAD_DIR is set — env wins over this setting."}
          </p>
        ) : null}
        <p className="text-xs">
          {dict?.settings.beatmapsDownloadKeepFiles ??
            "Changing this folder does not move files already downloaded. Pending imports stay with the old folder."}
        </p>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className="rx-btn-primary"
          disabled={pathMut.isPending || envWins || !dirty || !draft.trim()}
          onClick={() => pathMut.mutate(draft.trim())}
        >
          {pathMut.isPending ? dict?.settings.saving : dict?.settings.savePath}
        </button>
        <button
          type="button"
          className="rx-btn"
          disabled={
            pathMut.isPending ||
            envWins ||
            download.beatmapsDownloadPath == null
          }
          onClick={() => pathMut.mutate(null)}
        >
          {dict?.settings.clearOverride}
        </button>
      </div>

      {pathMut.error ? (
        <p className="mt-3 text-sm text-danger">{pathMut.error.message}</p>
      ) : null}
    </section>
  );
}
