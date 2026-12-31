<script lang="ts">
  /* Einstellungen → KI, "Diesen Monat": this month's AI requests, on whose key, the free tokens left this week and
     the most frequent kinds. */
  import { formatDateTime } from "../../ui/dates.ts";
  import type { AiSettings } from "../../server/ai/settings.ts";

  let { status, month }: { status: AiSettings["status"]; month: AiSettings["month"] } = $props();

  const number = (value: number) => new Intl.NumberFormat("de-DE").format(value || 0);
  const unlimited = $derived("unlimited" in status);
  const allowance = $derived("limit" in status ? status : null);
</script>

<section class="usage ink-card" aria-labelledby="usage-title">
  <div class="usage-main">
    <h2 id="usage-title" class="usage-label">Diesen Monat</h2>
    <p class="usage-count">
      <strong>{number(month.requests)}</strong><span
        >{month.requests === 1 ? "KI-Anfrage" : "KI-Anfragen"}{#if status.own}, über deinen eigenen Schlüssel{:else if unlimited},
          ohne Limit freigeschaltet{/if}</span
      >
    </p>
    {#if !status.own && !unlimited}{#if allowance?.limit}<p class="usage-left">
          Noch {number(allowance.left)} von {number(allowance.limit)} kostenlosen KI-Tokens diese Woche. Wieder voll am
          <time datetime={allowance.resetsAt.toISOString()}>{formatDateTime(allowance.resetsAt)}</time>.
        </p>
        <progress
          max={allowance.limit}
          value={Math.max(0, allowance.left)}
          aria-label="Verbleibende kostenlose KI-Tokens"
        ></progress>{:else}<p class="usage-left">
          Die KI ist noch nicht eingerichtet. Trag unten dein eigenes KI-Modell ein.
        </p>{/if}{/if}
  </div>
  {#if month.top.length}<ul class="usage-top l-list" aria-label="Am häufigsten">
      {#each month.top as kind (kind.label)}<li>
          <span>{kind.label}</span><span class="num">{number(kind.count)}</span>
        </li>{/each}
    </ul>{/if}
</section>
