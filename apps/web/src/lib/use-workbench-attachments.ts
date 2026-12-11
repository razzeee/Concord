import { useEffect, useRef, useState } from "react";
import {
  deleteUploadedWorkbenchFile,
  partitionWorkbenchFiles,
  stageWorkbenchFiles,
  uploadWorkbenchFile,
  type StagedWorkbenchFile,
} from "./workbench-files";
import {
  mergeStagedWorkbenchImages,
  revokeStagedWorkbenchImages,
  stageWorkbenchImageFiles,
  totalStagedImageBytes,
  toWorkbenchImageInputs,
  type StagedWorkbenchImage,
} from "./workbench-images";

interface ImageDraft {
  threadId: string | null;
  images: StagedWorkbenchImage[];
  error: string | null;
}

interface FileDraft {
  threadId: string | null;
  files: StagedWorkbenchFile[];
  error: string | null;
}

export function useWorkbenchAttachments(input: {
  workspaceId: string;
  activeThreadId: string | null;
  isSending: boolean;
  onDraftMutated?: () => void;
}) {
  const { workspaceId, activeThreadId, isSending, onDraftMutated } = input;

  const [imageDraft, setImageDraft] = useState<ImageDraft>({
    threadId: null,
    images: [],
    error: null,
  });
  const [fileDraft, setFileDraft] = useState<FileDraft>({
    threadId: null,
    files: [],
    error: null,
  });

  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const isSendingRef = useRef(isSending);
  isSendingRef.current = isSending;
  const imageDraftRef = useRef(imageDraft);
  imageDraftRef.current = imageDraft;
  const fileDraftRef = useRef(fileDraft);
  fileDraftRef.current = fileDraft;

  const controllersRef = useRef(new Map<string, AbortController>());
  const activeFileIdsRef = useRef(new Set<string>());
  const protectedUploadsRef = useRef(new Set<string>());

  const abortAndCleanupFiles = (
    threadId: string | null,
    files: readonly StagedWorkbenchFile[],
  ) => {
    for (const file of files) {
      activeFileIdsRef.current.delete(file.id);
      const controller = controllersRef.current.get(file.id);
      if (controller) {
        controller.abort();
        controllersRef.current.delete(file.id);
      }
      if (
        threadId &&
        file.uploadedId &&
        !protectedUploadsRef.current.has(file.uploadedId)
      ) {
        void deleteUploadedWorkbenchFile({
          workspaceId,
          threadId,
          attachmentId: file.uploadedId,
        });
      }
    }
  };

  const protectUploadsForRetry = (ids: readonly string[]) => {
    for (const id of ids) protectedUploadsRef.current.add(id);
  };

  const releaseRetryUploads = (ids: readonly string[]) => {
    for (const id of ids) protectedUploadsRef.current.delete(id);
  };

  useEffect(() => {
    const prevFiles = fileDraftRef.current;
    if (prevFiles.threadId && prevFiles.threadId !== activeThreadId) {
      abortAndCleanupFiles(prevFiles.threadId, prevFiles.files);
      setFileDraft({ threadId: activeThreadId, files: [], error: null });
    }
    const prevImages = imageDraftRef.current;
    if (prevImages.threadId && prevImages.threadId !== activeThreadId) {
      revokeStagedWorkbenchImages(prevImages.images);
      setImageDraft({ threadId: activeThreadId, images: [], error: null });
    }
  }, [activeThreadId, workspaceId]);

  useEffect(() => {
    return () => {
      revokeStagedWorkbenchImages(imageDraftRef.current.images);
      for (const controller of controllersRef.current.values()) {
        controller.abort();
      }
      controllersRef.current.clear();
      activeFileIdsRef.current.clear();
    };
  }, []);

  const startFileUpload = (
    targetThreadId: string,
    staged: StagedWorkbenchFile,
  ) => {
    const existing = controllersRef.current.get(staged.id);
    if (existing) existing.abort();
    const controller = new AbortController();
    controllersRef.current.set(staged.id, controller);

    void uploadWorkbenchFile({
      workspaceId,
      threadId: targetThreadId,
      file: staged.file,
      signal: controller.signal,
      onProgress: (progress) => {
        if (!activeFileIdsRef.current.has(staged.id)) return;
        setFileDraft((prev) => {
          if (prev.threadId !== targetThreadId) return prev;
          return {
            ...prev,
            files: prev.files.map((item) =>
              item.id === staged.id && item.status === "uploading"
                ? { ...item, progress }
                : item,
            ),
          };
        });
      },
    })
      .then((uploaded) => {
        controllersRef.current.delete(staged.id);
        if (
          !activeFileIdsRef.current.has(staged.id) ||
          activeThreadIdRef.current !== targetThreadId
        ) {
          void deleteUploadedWorkbenchFile({
            workspaceId,
            threadId: targetThreadId,
            attachmentId: uploaded.id,
          });
          return;
        }
        setFileDraft((prev) => {
          if (prev.threadId !== targetThreadId) return prev;
          return {
            ...prev,
            files: prev.files.map((item) =>
              item.id === staged.id
                ? {
                    ...item,
                    name: uploaded.name,
                    mimeType: uploaded.mimeType,
                    sizeBytes: uploaded.sizeBytes,
                    status: "ready",
                    progress: 100,
                    uploadedId: uploaded.id,
                    error: undefined,
                  }
                : item,
            ),
          };
        });
      })
      .catch((err: unknown) => {
        controllersRef.current.delete(staged.id);
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!activeFileIdsRef.current.has(staged.id)) return;
        const message =
          err instanceof Error ? err.message : "Failed to upload file";
        setFileDraft((prev) => {
          if (prev.threadId !== targetThreadId) return prev;
          return {
            ...prev,
            files: prev.files.map((item) =>
              item.id === staged.id
                ? { ...item, status: "error", error: message }
                : item,
            ),
          };
        });
      });
  };

  const addFiles = async (incomingFiles: File[]) => {
    const targetThreadId = activeThreadIdRef.current;
    if (incomingFiles.length === 0 || !targetThreadId || isSendingRef.current) {
      return;
    }
    onDraftMutated?.();

    const { images: imageFiles, files: genericFiles } =
      partitionWorkbenchFiles(incomingFiles);

    if (genericFiles.length > 0) {
      const currentFiles =
        fileDraftRef.current.threadId === targetThreadId
          ? fileDraftRef.current.files
          : [];
      const { accepted, errors } = stageWorkbenchFiles(
        genericFiles,
        currentFiles.length,
      );
      const nextFiles = [...currentFiles, ...accepted];
      for (const staged of accepted) {
        activeFileIdsRef.current.add(staged.id);
      }
      const nextDraft: FileDraft = {
        threadId: targetThreadId,
        files: nextFiles,
        error: errors.length > 0 ? errors.join(" ") : null,
      };
      fileDraftRef.current = nextDraft;
      setFileDraft(nextDraft);
      for (const staged of accepted) {
        startFileUpload(targetThreadId, staged);
      }
    }

    if (imageFiles.length > 0) {
      const currentImages =
        imageDraftRef.current.threadId === targetThreadId
          ? imageDraftRef.current.images
          : [];
      const { accepted, errors } = await stageWorkbenchImageFiles(
        imageFiles,
        currentImages.length,
        totalStagedImageBytes(currentImages),
      );
      if (
        activeThreadIdRef.current !== targetThreadId ||
        isSendingRef.current
      ) {
        revokeStagedWorkbenchImages(accepted);
        return;
      }
      setImageDraft((prev) => {
        const baseImages = prev.threadId === targetThreadId ? prev.images : [];
        if (prev.threadId !== targetThreadId && prev.images.length > 0) {
          revokeStagedWorkbenchImages(prev.images);
        }
        const merged = mergeStagedWorkbenchImages(baseImages, accepted);
        if (merged.rejected.length > 0) {
          revokeStagedWorkbenchImages(merged.rejected);
        }
        const allErrors = [...errors, ...merged.errors];
        return {
          threadId: targetThreadId,
          images: merged.next,
          error: allErrors.length > 0 ? allErrors.join(" ") : null,
        };
      });
    }
  };

  const removeImage = (id: string) => {
    onDraftMutated?.();
    setImageDraft((prev) => {
      if (prev.threadId !== activeThreadId) return prev;
      const target = prev.images.find((img) => img.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return {
        threadId: prev.threadId,
        images: prev.images.filter((img) => img.id !== id),
        error: null,
      };
    });
  };

  const removeFile = (id: string) => {
    onDraftMutated?.();
    const targetThreadId = activeThreadIdRef.current;
    const target =
      fileDraftRef.current.threadId === targetThreadId
        ? fileDraftRef.current.files.find((f) => f.id === id)
        : undefined;
    if (target) {
      abortAndCleanupFiles(targetThreadId, [target]);
    }
    setFileDraft((prev) => {
      if (prev.threadId !== activeThreadId) return prev;
      const next = {
        threadId: prev.threadId,
        files: prev.files.filter((f) => f.id !== id),
        error: null,
      };
      fileDraftRef.current = next;
      return next;
    });
  };

  const retryFile = (id: string) => {
    const targetThreadId = activeThreadIdRef.current;
    if (!targetThreadId || isSendingRef.current) return;
    const target =
      fileDraftRef.current.threadId === targetThreadId
        ? fileDraftRef.current.files.find((f) => f.id === id)
        : undefined;
    if (!target) return;
    const retried: StagedWorkbenchFile = {
      ...target,
      status: "uploading",
      progress: 0,
      error: undefined,
    };
    activeFileIdsRef.current.add(id);
    setFileDraft((prev) => {
      if (prev.threadId !== targetThreadId) return prev;
      return {
        ...prev,
        error: null,
        files: prev.files.map((item) => (item.id === id ? retried : item)),
      };
    });
    startFileUpload(targetThreadId, retried);
  };

  const clearAfterSend = (threadId: string) => {
    setImageDraft((prev) => {
      if (prev.threadId !== threadId) return prev;
      revokeStagedWorkbenchImages(prev.images);
      return { threadId, images: [], error: null };
    });
    setFileDraft((prev) => {
      if (prev.threadId !== threadId) return prev;
      for (const file of prev.files) {
        activeFileIdsRef.current.delete(file.id);
      }
      const next = { threadId, files: [], error: null };
      fileDraftRef.current = next;
      return next;
    });
  };

  const collectForSend = () => {
    const activeImages =
      imageDraftRef.current.threadId === activeThreadIdRef.current
        ? imageDraftRef.current.images
        : [];
    const activeFiles =
      fileDraftRef.current.threadId === activeThreadIdRef.current
        ? fileDraftRef.current.files
        : [];
    if (activeFiles.some((f) => f.status !== "ready")) {
      return null;
    }
    return {
      images: toWorkbenchImageInputs(activeImages),
      imageIds: activeImages.map((image) => image.id),
      attachmentIds: activeFiles
        .map((f) => f.uploadedId)
        .filter((id): id is string => Boolean(id)),
    };
  };

  const images =
    imageDraft.threadId === activeThreadId ? imageDraft.images : [];
  const files = fileDraft.threadId === activeThreadId ? fileDraft.files : [];
  const error =
    [
      imageDraft.threadId === activeThreadId ? imageDraft.error : null,
      fileDraft.threadId === activeThreadId ? fileDraft.error : null,
    ]
      .filter(Boolean)
      .join(" ") || null;

  return {
    images,
    files,
    error,
    addFiles,
    removeImage,
    removeFile,
    retryFile,
    clearAfterSend,
    collectForSend,
    protectUploadsForRetry,
    releaseRetryUploads,
  };
}
