import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import { cleanTrackName } from "../shared/cleanTrackName";
import {
  buildAutoMatchUpdatePlan,
  buildRequestMatchUpdatePlan,
  canPlayRequest,
  PLAYBACK_PAYMENT_CONDITION,
} from "../shared/confirmedPlayback";
import { finalizeStalePendingPlayed } from "../shared/finalizePendingPlayed";
import type { EventRecord, NowPlayingSlot, RequestRecord } from "../shared/types";
import { docClient, env, json, parseBody } from "../shared/utils";
import { authorizeBridgeRequest } from "../shared/bridgeAuth";

interface PushTrackInput {
  title: string;
  artist?: string;
  sourceId?: string;
  /**
   * Set only by a token-authenticated live reader after mixer/on-air
   * confirmation. File/history readers omit this and keep deferred playback.
   */
  playbackConfirmed?: boolean;
  sourceLayer?: number;
  sourceName?: string;
  sourceAliasId?: string;
}

const REMIX_WORDS = ["remix", "mix", "edit", "version", "vip", "bootleg", "rework"];

const DJ_POOL_TAGS = [
  "dirty", "clean", "explicit", "radio edit",
  "cln",
  "quick hit", "quick hitter", "short edit",
  "intro", "outro", "intro edit", "outro edit",
  "instrumental", "acapella", "acap",
  "funkymix", "x-mix", "xtendz",
  "transition", "re-drum", "redrum", "hype",
  "ck cut", "dj edit", "dj tool",
];

const DJ_POOL_RE = new RegExp(
  "\\b(" + DJ_POOL_TAGS.join("|") + ")\\b", "gi",
);

function normalize(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/_/g, " ")
    .replace(/[^\w\s]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function squash(raw: string): string {
  return normalize(raw).replace(/\s+/g, "");
}

function stripDjPoolTags(raw: string): string {
  let s = raw;
  s = s.replace(/^\d{1,3}\s+/, "");
  s = s.replace(DJ_POOL_RE, " ");
  s = s.replace(/\b(?:by\s+\w[\w\s]{0,25})$/i, "");
  s = s.replace(/\s+(?:ft\.?|feat\.?|featuring)\s+/gi, " ");
  return s.replace(/\s{2,}/g, " ").trim();
}

function coreTitle(raw: string): string {
  const noBrackets = raw.replace(/\((.*?)\)|\[(.*?)\]/g, " ");
  const stripped = REMIX_WORDS.reduce(
    (acc, word) => acc.replace(new RegExp(`\\b${word}\\b`, "gi"), " "),
    noBrackets,
  );
  return normalize(stripDjPoolTags(stripped));
}

function remixTag(raw: string): string {
  const match = raw.match(/\((.*?)\)|\[(.*?)\]/g)?.join(" ") ?? "";
  const normalized = normalize(match || raw);
  return REMIX_WORDS.some((word) => normalized.includes(word)) ? normalized : "";
}

function tokens(value: string): Set<string> {
  return new Set(normalize(value).split(" ").filter(Boolean));
}

function coreTokens(value: string): Set<string> {
  return new Set(normalize(stripDjPoolTags(value)).split(" ").filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const intersection = [...a].filter((token) => b.has(token)).length;
  const union = new Set([...a, ...b]).size;
  return intersection / union;
}

function containsAllTokens(haystack: Set<string>, needle: Set<string>): boolean {
  if (!needle.size) return false;
  return [...needle].every((t) => haystack.has(t));
}

function scoreMatch(request: RequestRecord, playedTitle: string, playedArtist?: string): number {
  const requestTitle = request.songTitle ?? "";
  const requestArtist = request.artistName ?? "";
  const playedTitleNorm = normalize(playedTitle);
  const requestTitleNorm = normalize(requestTitle);
  const playedCore = coreTitle(playedTitle);
  const requestCore = coreTitle(requestTitle);

  let score = 0;

  if (playedTitleNorm === requestTitleNorm) score += 100;
  else if (playedCore === requestCore) score += 80;

  const playedCoreSquashed = squash(playedCore);
  const requestCoreSquashed = squash(requestCore);
  if (
    requestCoreSquashed.length >= 6
    && playedCoreSquashed
    && playedCoreSquashed.includes(requestCoreSquashed)
    && playedCore !== requestCore
  ) {
    score += 55;
  }

  const playedCoreTokens = coreTokens(playedTitle);
  const requestCoreTokens = coreTokens(requestTitle);

  if (containsAllTokens(playedCoreTokens, requestCoreTokens)) score += 40;
  else if (containsAllTokens(requestCoreTokens, playedCoreTokens)) score += 30;

  const requestTokenList = [...requestCoreTokens];
  if (
    requestTokenList.length === 1
    && requestTokenList[0].length >= 4
    && playedCoreTokens.has(requestTokenList[0])
  ) {
    score += 15;
  }

  score += jaccard(playedCoreTokens, requestCoreTokens) * 40;

  const playedRemix = remixTag(playedTitle);
  const requestRemix = remixTag(requestTitle);
  if (playedRemix && requestRemix && playedRemix === requestRemix) score += 20;

  if (playedArtist) {
    const pa = normalize(stripDjPoolTags(playedArtist));
    const ra = normalize(requestArtist);
    if (pa && ra && pa === ra) {
      score += 25;
    } else if (pa && ra) {
      const paTokens = new Set(pa.split(" ").filter(Boolean));
      const raTokens = new Set(ra.split(" ").filter(Boolean));
      if (containsAllTokens(paTokens, raTokens) || containsAllTokens(raTokens, paTokens)) {
        score += 20;
      } else if (pa.includes(ra) || ra.includes(pa)) {
        score += 15;
      } else {
        score -= 5;
      }
    }
  }

  return score;
}

const DEFAULT_PUSH_SOURCE_ID = "rekordbox-push";

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const eventId = event.pathParameters?.eventId;
  if (!eventId) return json(400, { error: "eventId is required" });

  const rawInput = parseBody<PushTrackInput>(event.body);
  if (!rawInput?.title?.trim()) return json(400, { error: "title is required" });

  const input = { ...rawInput };
  const looksLikeBpm = /^\d{2,3}\s*(bpm)?$/i.test((input.artist ?? "").trim());
  const hasArtistInTitle = /^.+?\s+[-–—]\s+.+$/.test(input.title);
  if (hasArtistInTitle && (!input.artist?.trim() || looksLikeBpm)) {
    const m = input.title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (m) {
      console.log("pushTrack: split artist/title from combined field", {
        raw: rawInput.title,
        rawArtist: rawInput.artist,
        artist: m[1].trim(),
        title: m[2].trim(),
      });
      input.artist = m[1].trim();
      input.title = m[2].trim();
    }
  }

  const eventResponse = await docClient.send(
    new GetCommand({ TableName: env.eventsTableName, Key: { eventId } }),
  );
  const eventRecord = eventResponse.Item as EventRecord | undefined;
  if (!eventRecord) {
    console.log("pushTrack: event not found", { eventId });
    return json(404, { error: "Event not found" });
  }

  const bridgeAuthorization = await authorizeBridgeRequest(event, eventRecord);
  if (!bridgeAuthorization) {
    console.log("pushTrack: invalid Bridge credential", { eventId });
    return json(403, { error: "Invalid Bridge credential" });
  }
  if (bridgeAuthorization.device) {
    input.sourceId = bridgeAuthorization.device.sourceId;
  }

  const PUSH_SOURCE_ID = input.sourceId?.trim() || DEFAULT_PUSH_SOURCE_ID;

  if (eventRecord.blockedPushSources?.includes(PUSH_SOURCE_ID)) {
    console.log("pushTrack: blocked source", { eventId, sourceId: PUSH_SOURCE_ID });
    return json(403, { error: "This source has been disconnected by the event admin." });
  }

  // Finalise any stale pending matches across all sources before we do anything else.
  // This catches cases where a DJ stops pushing tracks before the next song change.
  try {
    await finalizeStalePendingPlayed(eventRecord, { reason: "pushTrack" });
  } catch (err) {
    console.warn("pushTrack: finalizeStalePendingPlayed failed", String(err));
  }

  const baseSourceId = PUSH_SOURCE_ID.replace(/-showkontrol$/i, "");
  const sourceAliasId = input.sourceAliasId?.trim();
  const matchingSource = (eventRecord.livePlaylistSources ?? []).find(
    (s) =>
      s.id === PUSH_SOURCE_ID
      || s.id === sourceAliasId
      || s.id === baseSourceId
      || s.id === "rekordbox",
  );
  const sourceDjName = matchingSource?.djName || matchingSource?.name || PUSH_SOURCE_ID;

  const now = new Date().toISOString();

  const trackNorm = normalize(`${input.artist ?? ""} ${input.title}`);
  const lastPushed = eventRecord.autoMatchState?.[PUSH_SOURCE_ID]?.lastPushedTrackNorm
    ?? eventRecord.autoMatchState?.[PUSH_SOURCE_ID]?.lastMatchedTrackNorm;
  if (trackNorm && lastPushed && trackNorm === lastPushed) {
    console.log("pushTrack: duplicate track, refreshing slot", {
      sourceId: PUSH_SOURCE_ID, trackNorm: trackNorm.slice(0, 60),
    });
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "SET #ams.#sid.#lpa = :now, updatedAt = :now",
          ExpressionAttributeNames: {
            "#ams": "autoMatchState",
            "#sid": PUSH_SOURCE_ID,
            "#lpa": "lastPushedAt",
          },
          ExpressionAttributeValues: { ":now": now },
        }),
      );
    } catch (err) {
      console.warn("pushTrack: failed to refresh lastPushedAt on duplicate", String(err));
    }
    if (eventRecord.nowPlayingAutoEnabled) {
      const slotId = `src-${PUSH_SOURCE_ID}`;
      const existingSlots: NowPlayingSlot[] = eventRecord.nowPlayingSlots ?? [];
      const slot = existingSlots.find((s) => s.id === slotId);
      if (slot) {
        const refreshed = existingSlots.map((s) =>
          s.id === slotId ? { ...s, active: true, updatedAt: now } : s,
        );
        try {
          await docClient.send(
            new UpdateCommand({
              TableName: env.eventsTableName,
              Key: { eventId },
              UpdateExpression: "SET #nps = :slots, updatedAt = :now",
              ExpressionAttributeNames: { "#nps": "nowPlayingSlots" },
              ExpressionAttributeValues: { ":slots": refreshed, ":now": now },
            }),
          );
        } catch (err) {
          console.error("pushTrack: failed to refresh slot on duplicate", {
            sourceId: PUSH_SOURCE_ID, error: String(err),
          });
        }
      } else {
        console.log("pushTrack: duplicate but no existing slot found, creating one", { slotId });
        try {
          const djBrand = eventRecord.djBrandName || "DJ";
          const rawDisplay = [input.title, input.artist].filter(Boolean).join(" - ");
          const cleaned = await cleanTrackName(rawDisplay, djBrand);
          const updatedSlots = [...existingSlots, {
            id: slotId,
            djName: sourceDjName,
            songTitle: cleaned,
            active: true,
            updatedAt: now,
          }];
          await docClient.send(
            new UpdateCommand({
              TableName: env.eventsTableName,
              Key: { eventId },
              UpdateExpression: "SET #nps = :slots, updatedAt = :now",
              ExpressionAttributeNames: { "#nps": "nowPlayingSlots" },
              ExpressionAttributeValues: { ":slots": updatedSlots, ":now": now },
            }),
          );
        } catch (err) {
          console.error("pushTrack: failed to create slot on duplicate", {
            sourceId: PUSH_SOURCE_ID, error: String(err),
          });
        }
      }
    }
    return json(200, { matched: false, reason: "Duplicate track, already processed." });
  }

  const pendingRequestId = eventRecord.autoMatchState?.[PUSH_SOURCE_ID]?.pendingPlayedRequestId;
  const pendingReviewedBy = eventRecord.autoMatchState?.[PUSH_SOURCE_ID]?.pendingPlayedReviewedBy;
  if (pendingRequestId) {
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: env.requestsTableName,
          Key: { eventId, requestId: pendingRequestId },
          ConditionExpression: "attribute_exists(eventId) and attribute_exists(requestId) and #status = :approved and " + PLAYBACK_PAYMENT_CONDITION,
          UpdateExpression:
            "SET #status = :status, playedAt = :playedAt",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":status": "played",
            ":approved": "approved",
            ":verifiedTip": "verified",
            ":playedAt": now,
          },
          ReturnValues: "NONE",
        }),
      );
      console.log("Deferred played:", pendingRequestId, "by", pendingReviewedBy);
    } catch {
      console.log("Deferred played skip (already changed):", pendingRequestId);
    }
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "REMOVE #ams.#sid.#ppri, #ams.#sid.#pprb",
          ExpressionAttributeNames: {
            "#ams": "autoMatchState", "#sid": PUSH_SOURCE_ID,
            "#ppri": "pendingPlayedRequestId", "#pprb": "pendingPlayedReviewedBy",
          },
        }),
      );
    } catch (err) {
      console.error("pushTrack: failed to clear pendingPlayed from autoMatchState", {
        sourceId: PUSH_SOURCE_ID, error: String(err),
      });
    }
  }

  console.log("pushTrack:", JSON.stringify({
    title: input.title, artist: input.artist, sourceId: PUSH_SOURCE_ID,
    playbackConfirmed: input.playbackConfirmed === true,
    sourceLayer: input.sourceLayer,
    sourceName: input.sourceName,
    sourceAliasId,
    coreTitle: coreTitle(input.title),
    coreArtist: input.artist ? normalize(stripDjPoolTags(input.artist)) : undefined,
  }));

  const [approvedResp, pendingResp] = await Promise.all([
    docClient.send(
      new QueryCommand({
        TableName: env.requestsTableName,
        IndexName: "eventId-status-index",
        KeyConditionExpression: "eventId = :eventId and #status = :status",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":eventId": eventId, ":status": "approved" },
      }),
    ),
    docClient.send(
      new QueryCommand({
        TableName: env.requestsTableName,
        IndexName: "eventId-status-index",
        KeyConditionExpression: "eventId = :eventId and #status = :status",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":eventId": eventId, ":status": "pending" },
      }),
    ),
  ]);
  const candidates = [
    ...((approvedResp.Items ?? []) as RequestRecord[]),
    ...((pendingResp.Items ?? []) as RequestRecord[]),
  ].filter(canPlayRequest);
  console.log("match candidates:", {
    approved: approvedResp.Items?.length ?? 0,
    pending: pendingResp.Items?.length ?? 0,
  });

  try {
    if (!eventRecord.autoMatchState) {
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "SET #ams = if_not_exists(#ams, :emptyMap)",
          ExpressionAttributeNames: { "#ams": "autoMatchState" },
          ExpressionAttributeValues: { ":emptyMap": {} },
        }),
      );
    }
    if (!eventRecord.autoMatchState?.[PUSH_SOURCE_ID]) {
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "SET #ams.#sid = if_not_exists(#ams.#sid, :emptyMap)",
          ExpressionAttributeNames: { "#ams": "autoMatchState", "#sid": PUSH_SOURCE_ID },
          ExpressionAttributeValues: { ":emptyMap": {} },
        }),
      );
    }
    await docClient.send(
      new UpdateCommand({
        TableName: env.eventsTableName,
        Key: { eventId },
        UpdateExpression:
          "SET #ams.#sid.#lptn = :tn, #ams.#sid.#lpa = :now, updatedAt = :now",
        ExpressionAttributeNames: {
          "#ams": "autoMatchState",
          "#sid": PUSH_SOURCE_ID,
          "#lptn": "lastPushedTrackNorm",
          "#lpa": "lastPushedAt",
        },
        ExpressionAttributeValues: { ":tn": trackNorm, ":now": now },
      }),
    );
  } catch (err) {
    console.error("pushTrack: failed to update autoMatchState", {
      sourceId: PUSH_SOURCE_ID, error: String(err),
    });
  }

  if (eventRecord.nowPlayingAutoEnabled) {
    try {
      const djBrand = eventRecord.djBrandName || "DJ";
      const rawDisplay = [input.title, input.artist].filter(Boolean).join(" - ");
      const cleaned = await cleanTrackName(rawDisplay, djBrand);
      const existingSlots: NowPlayingSlot[] = eventRecord.nowPlayingSlots ?? [];
      const slotId = `src-${PUSH_SOURCE_ID}`;
      const updatedSlots = existingSlots.filter((s) => s.id !== slotId);
      updatedSlots.push({
        id: slotId,
        djName: sourceDjName,
        songTitle: cleaned,
        active: true,
        updatedAt: now,
      });
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "SET #nps = :slots, updatedAt = :now",
          ExpressionAttributeNames: { "#nps": "nowPlayingSlots" },
          ExpressionAttributeValues: { ":slots": updatedSlots, ":now": now },
        }),
      );
    } catch (err) {
      console.error("pushTrack: failed to update nowPlayingSlots", {
        sourceId: PUSH_SOURCE_ID, error: String(err),
      });
    }
  }

  if (!candidates.length) {
    return json(200, {
      matched: false,
      reason: "No approved requests to match.",
      pushedTrack: { title: input.title, artist: input.artist },
    });
  }

  const ranked = candidates
    .map((r) => ({ request: r, score: scoreMatch(r, input.title, input.artist) }))
    .sort((a, b) => b.score - a.score);

  console.log("scores:", JSON.stringify(
    ranked.slice(0, 5).map((e) => ({
      song: e.request.songTitle, artist: e.request.artistName,
      score: Number(e.score.toFixed(2)),
    })),
  ));

  const best = ranked[0];
  if (!best || best.score < 55) {
    return json(200, {
      matched: false,
      reason: "No strong title match",
      pushedTrack: { title: input.title, artist: input.artist },
      topCandidates: ranked.slice(0, 3).map((e) => ({
        requestId: e.request.requestId,
        songTitle: e.request.songTitle,
        artistName: e.request.artistName,
        score: Number(e.score.toFixed(2)),
      })),
    });
  }

  try {
    await docClient.send(
      new UpdateCommand({
        TableName: env.eventsTableName,
        Key: { eventId },
        UpdateExpression:
          "SET #fireSaleActive = :off, #fireSaleMessage = :empty, updatedAt = :now",
        ExpressionAttributeNames: {
          "#fireSaleActive": "fireSaleActive",
          "#fireSaleMessage": "fireSaleMessage",
        },
        ExpressionAttributeValues: { ":off": false, ":empty": "", ":now": now },
      }),
    );
  } catch (err) {
    console.error("pushTrack: failed to reset fire sale", { error: String(err) });
  }

  const reviewedBy = `auto:${PUSH_SOURCE_ID}:${sourceDjName}`;
  const matchedWasPending = best.request.status === "pending";

  const playbackConfirmed = input.playbackConfirmed === true;

  console.log(playbackConfirmed ? "MATCH (confirmed played):" : "MATCH (deferred played):", JSON.stringify({
    requestId: best.request.requestId,
    requestSong: best.request.songTitle,
    requestArtist: best.request.artistName,
    score: Number(best.score.toFixed(2)),
    matchedWasPending,
  }));

  const requestUpdate = buildRequestMatchUpdatePlan({
    playbackConfirmed,
    matchedWasPending,
    now,
    reviewedBy,
  });
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: env.requestsTableName,
        Key: { eventId, requestId: best.request.requestId },
        ConditionExpression: requestUpdate.conditionExpression,
        UpdateExpression: requestUpdate.updateExpression,
        ExpressionAttributeNames: requestUpdate.expressionAttributeNames,
        ExpressionAttributeValues: requestUpdate.expressionAttributeValues,
        ReturnValues: "NONE",
      }),
    );
  } catch (err) {
    console.error("pushTrack: failed to set reviewedAt on matched request", {
      requestId: best.request.requestId, error: String(err),
    });
    // The Bridge retry queue can safely retry only if duplicate suppression is
    // cleared. Otherwise a transient request-table failure would permanently
    // skip this confirmed playback.
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: env.eventsTableName,
          Key: { eventId },
          UpdateExpression: "REMOVE #ams.#sid.#lptn",
          ExpressionAttributeNames: {
            "#ams": "autoMatchState",
            "#sid": PUSH_SOURCE_ID,
            "#lptn": "lastPushedTrackNorm",
          },
        }),
      );
    } catch (rollbackError) {
      console.error("pushTrack: failed to clear duplicate state after request update failure", {
        sourceId: PUSH_SOURCE_ID,
        error: String(rollbackError),
      });
    }
    return json(500, {
      error: "Matched the track but could not update the request. The Bridge will retry.",
    });
  }

  try {
    const autoMatchUpdate = buildAutoMatchUpdatePlan({
      playbackConfirmed,
      sourceId: PUSH_SOURCE_ID,
      trackNorm,
      now,
      requestId: best.request.requestId,
      reviewedBy,
    });
    await docClient.send(
      new UpdateCommand({
        TableName: env.eventsTableName,
        Key: { eventId },
        UpdateExpression: autoMatchUpdate.updateExpression,
        ExpressionAttributeNames: autoMatchUpdate.expressionAttributeNames,
        ExpressionAttributeValues: autoMatchUpdate.expressionAttributeValues,
      }),
    );
  } catch (err) {
    console.error("pushTrack: failed to update autoMatchState with match", {
      sourceId: PUSH_SOURCE_ID, requestId: best.request.requestId, error: String(err),
    });
  }

  return json(200, {
    matched: true,
    sourceId: PUSH_SOURCE_ID,
    sourceName: sourceDjName,
    confidenceScore: Number(best.score.toFixed(2)),
    playbackConfirmed,
    pushedTrack: { title: input.title, artist: input.artist },
    request: playbackConfirmed
      ? { ...best.request, status: "played", playedAt: now, reviewedAt: now, reviewedBy }
      : { ...best.request, status: matchedWasPending ? "approved" : best.request.status },
  });
};
