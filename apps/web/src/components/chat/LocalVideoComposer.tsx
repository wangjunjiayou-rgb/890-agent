import { useGT } from "gt-react";
import { DownloadIcon, FolderOpenIcon, XIcon } from "lucide-react";
import { create } from "zustand";
import { Button } from "../ui/button";

type VideoDraft = {
  text: string;
  busy: boolean;
  result?: { path: string } | { error: string } | undefined;
};

export const useLocalVideo = create<Record<string, VideoDraft>>(() => ({}));

export function attachLocalVideo(key: string) {
  if (!useLocalVideo.getState()[key]) useLocalVideo.setState({ [key]: { text: "", busy: false } });
}

export function LocalVideoComposer({ threadKey }: { threadKey: string }) {
  const gt = useGT();
  const draft = useLocalVideo((state) => state[threadKey]);
  const bridge = window.desktopBridge?.localVideo;
  if (!draft || !bridge) return null;

  const patch = (value: Partial<VideoDraft>) =>
    useLocalVideo.setState((state) => ({ [threadKey]: { ...state[threadKey]!, ...value } }));
  const submit = async () => {
    const current = useLocalVideo.getState()[threadKey];
    if (!current?.text.trim() || current.busy) return;
    patch({ busy: true, result: undefined });
    try {
      const result = await bridge.download(current.text);
      patch({ busy: false, result, ...("path" in result ? { text: "" } : {}) });
    } catch {
      patch({ busy: false, result: { error: gt("Download failed. Please try again.") } });
    }
  };
  const dismiss = () => {
    const next = { ...useLocalVideo.getState() };
    delete next[threadKey];
    useLocalVideo.setState(next, true);
  };
  return (
    <form
      className="space-y-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center gap-2 text-sm">
        <DownloadIcon className="size-4 text-muted-foreground" />
        <span className="flex-1 font-medium">{gt("Video download")}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={draft.busy}
          aria-label={gt("Remove skill")}
          onClick={dismiss}
        >
          <XIcon className="size-4" />
        </Button>
      </div>
      <input
        className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        aria-label={gt("Video share link")}
        placeholder={gt("Paste the video share link or share text")}
        autoFocus
        disabled={draft.busy}
        value={draft.text}
        onChange={(e) => patch({ text: e.target.value })}
      />
      {/weixin\.qq\.com\/(?:sph\/|finder-preview\/pages\/sph)/i.test(draft.text) && (
        <p className="text-xs text-muted-foreground">
          分享页只提供封面时，视频号链接将交给 BugPK 解析。视频从腾讯下载到本机。
        </p>
      )}
      <div className="flex items-center gap-2">
        <div role="status" className="min-w-0 flex-1 break-all text-xs text-muted-foreground">
          {draft.result && "error" in draft.result
            ? draft.result.error
            : (draft.result?.path ?? gt("Save to Downloads / 890 Agent"))}
        </div>
        {draft.result && "path" in draft.result && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={async () => {
              try {
                if (!(await bridge.openFolder())) return;
              } catch {
                /* Report a local shell failure. */
              }
              patch({ result: { error: gt("Could not open the downloads folder.") } });
            }}
          >
            <FolderOpenIcon className="size-4" />
            {gt("Open folder")}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={draft.busy || !draft.text.trim()}>
          {draft.busy ? gt("Downloading…") : gt("Download")}
        </Button>
      </div>
    </form>
  );
}
