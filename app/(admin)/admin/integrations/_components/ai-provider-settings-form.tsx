"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { IntegrationSettingsSummary } from "@/lib/integration-settings";
import { IntegrationCard } from "./integration-card";
import { SecretInput } from "./secret-input";

type AiSection = IntegrationSettingsSummary["aiSummary"];

interface Props {
  collapsible?: boolean;
  defaultOpen?: boolean;
  initial: AiSection;
  kind: "summary" | "translator";
}

const COPY = {
  summary: {
    title: "AI Summary",
    description:
      "AI-written summaries of long ticket conversations for agent handoffs. Works with any OpenAI-compatible chat completions API (OpenAI, OpenRouter, Ollama, …).",
    note: "Ticket conversation content is sent to this provider to generate summaries.",
    payloadKey: "aiSummary",
    testedKey: "aiSummary",
    testPath: "/api/admin/integration-settings/ai/summary/test",
    savedMessage: "AI Summary settings saved.",
    removedMessage: "AI Summary settings removed.",
  },
  translator: {
    title: "AI Translator",
    description:
      "Translate customer messages, replies, and internal notes from any language to English. Separate from AI Summary — can use its own provider or the same one.",
    note: "Messages translated are sent to this provider. Translations are cached per message and shown below the original text.",
    payloadKey: "aiTranslate",
    testedKey: "aiTranslate",
    testPath: "/api/admin/integration-settings/ai/translator/test",
    savedMessage: "AI Translator settings saved.",
    removedMessage: "AI Translator settings removed.",
  },
} as const;

/** Shared form for both AI provider cards (summary and translator). */
export function AiProviderSettingsForm({
  initial,
  kind,
  collapsible,
  defaultOpen,
}: Props) {
  const copy = COPY[kind];
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState("");
  const [hasApiKey, setHasApiKey] = useState(initial.hasApiKey);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [lastTestedAt, setLastTestedAt] = useState(initial.lastTestedAt);
  const [lastTestOk, setLastTestOk] = useState(initial.lastTestOk);
  const [lastTestError, setLastTestError] = useState(initial.lastTestError);

  const configured = hasApiKey;

  async function patch(body: Record<string, unknown>, message: string) {
    const res = await fetch("/api/admin/integration-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [copy.payloadKey]: body }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      tested?: Record<string, { message: string; ok: boolean }>;
    };
    if (!res.ok) {
      toast.error(data.error ?? "Failed to save.");
      return null;
    }
    toast.success(message);
    return data;
  }

  async function save() {
    setSaving(true);
    try {
      const data = await patch(
        { baseUrl, model, apiKey: apiKey || undefined },
        copy.savedMessage
      );
      if (data) {
        if (apiKey) {
          setHasApiKey(true);
        }
        setApiKey("");
        const tested = data.tested?.[copy.testedKey];
        setLastTestedAt(tested ? new Date().toISOString() : null);
        setLastTestOk(tested ? tested.ok : null);
        setLastTestError(tested && !tested.ok ? tested.message : null);
        if (tested && !tested.ok) {
          toast.error(`Saved, but connection test failed: ${tested.message}`);
        }
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setRemoving(true);
    try {
      const data = await patch(
        { baseUrl: "", model: "", apiKey: "" },
        copy.removedMessage
      );
      if (data) {
        setBaseUrl("");
        setModel("");
        setApiKey("");
        setHasApiKey(false);
        setLastTestedAt(null);
        setLastTestOk(null);
        setLastTestError(null);
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setRemoving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    try {
      const res = await fetch(copy.testPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: baseUrl || undefined,
          apiKey: apiKey || undefined,
        }),
      });
      const result = (await res.json().catch(() => ({}))) as {
        message?: string;
        ok?: boolean;
      };
      const ok = res.ok && !!result.ok;
      setLastTestedAt(new Date().toISOString());
      setLastTestOk(ok);
      setLastTestError(ok ? null : (result.message ?? "Test failed."));
      if (ok) {
        toast.success(result.message ?? "Connection succeeded.");
      } else {
        toast.error(result.message ?? "Connection test failed.");
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setTesting(false);
    }
  }

  return (
    <IntegrationCard
      collapsible={collapsible}
      configured={configured}
      defaultOpen={defaultOpen}
      description={copy.description}
      note={copy.note}
      onRemove={remove}
      onSave={save}
      onTest={testConnection}
      removing={removing}
      saving={saving}
      testing={testing}
      title={copy.title}
      verification={{ lastTestedAt, lastTestOk, lastTestError }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={`${kind}-api-key`}>API key</Label>
        <SecretInput
          disabled={saving}
          hasSavedValue={hasApiKey}
          id={`${kind}-api-key`}
          onChange={setApiKey}
          value={apiKey}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${kind}-base-url`}>Base URL</Label>
          <Input
            disabled={saving}
            id={`${kind}-base-url`}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
            value={baseUrl}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${kind}-model`}>Model</Label>
          <Input
            disabled={saving}
            id={`${kind}-model`}
            onChange={(e) => setModel(e.target.value)}
            placeholder="gpt-4o-mini"
            value={model}
          />
        </div>
      </div>
    </IntegrationCard>
  );
}
