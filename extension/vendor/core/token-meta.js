// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/token-meta.ts by scripts/vendor-core.mjs — do not edit

// What a token says about itself, and what its policy allows — the pure
// parts of making and reading tokens:
//
//   * CIP-25 (label 721) for one NFT or a whole collection in one
//     transaction, and reading it back;
//   * CIP-68 names: which of the four labelled kinds an asset name is, and
//     the reference token that carries its details;
//   * registry-style details of a coin (CIP-26's fields: ticker, decimals,
//     description, url, logo), checked to the registry's limits;
//   * a native-script policy in plain terms: whose key, until when.

import { fail } from "./errors.js";
                                          
                                                       
import { earliestBeforeSlot, keyHashesOf, policyIsOpenAt } from "./native-script.js";
                                          
import { ok } from "./result.js";

// --- CIP-25 ------------------------------------------------------------------------------

/** One asset's entry under label 721. `assetName` is the name as text (CIP-25 version 1). */
                         
                    
               
                       
                                                                  
                 
                                                                                 
                                
  

export const CIP25_VERSION = "1.0";

/** `data:image/png;base64,…` → `image/png`. */
export function mediaTypeOfDataUri(uri        )                {
  return /^data:([a-z]+\/[a-z0-9+.-]+)[;,]/i.exec(uri)?.[1]?.toLowerCase() ?? null;
}

/**
 * The label-721 value for several assets of one policy, minted together:
 * `{ <policy id>: { <asset name>: { name, image, mediaType, description, … } }, version: "1.0" }`.
 * Plain JSON: `toMetadatum` splits the long strings.
 */
export function cip25Payload(policyId        , items                      )               {
  if (!/^[0-9a-f]{56}$/.test(policyId)) return fail("INVALID_METADATA", "a policy id is 56 hex characters");
  if (items.length === 0) return fail("INVALID_METADATA", "nothing to describe");
  const assets                        = {};
  for (const item of items) {
    if (!item.assetName || new TextEncoder().encode(item.assetName).length > 32) return fail("INVALID_METADATA", "an asset name is 1 to 32 bytes", { name: item.assetName });
    if (Object.hasOwn(assets, item.assetName)) return fail("INVALID_METADATA", `two things in one mint cannot share a name: ${item.assetName}`, { name: item.assetName });
    if (!item.name) return fail("INVALID_METADATA", "every entry needs a name");
    const fields                        = { ...(item.extra ?? {}), name: item.name };
    if (item.description) fields["description"] = item.description;
    if (item.image) {
      fields["image"] = item.image;
      const type = mediaTypeOfDataUri(item.image);
      if (type) fields["mediaType"] = type;
    }
    assets[item.assetName] = fields;
  }
  return ok({ [policyId]: assets, version: CIP25_VERSION });
}

/** A metadatum string, or a list of chunks, as one string. */
export function metadataText(v         )                {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string")) return v.join("");
  return null;
}

                         
                      
                             
                       
                           
                                                              
                                
  

function plain(v         )       {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string" || typeof v === "number") return v;
  if (Array.isArray(v)) return metadataText(v) ?? v.map(plain);
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), plain(x)]));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return String(v);
}

/**
 * One asset's CIP-25 entry out of a decoded label-721 value. Looks the
 * asset up by its name as text (version 1) and by its name in hex (version 2).
 */
export function readCip25(label721         , policyId        , assetNameHex        , assetNameText        )                   {
  if (!label721 || typeof label721 !== "object") return null;
  const byPolicy = (label721                           )[policyId];
  if (!byPolicy || typeof byPolicy !== "object") return null;
  const entry = (byPolicy                           )[assetNameText] ?? (byPolicy                           )[assetNameHex];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const e = entry                           ;
  const image = metadataText(e["image"]);
  return {
    name: metadataText(e["name"]),
    description: metadataText(e["description"]),
    image: image && /^(data:image\/|https:\/\/|ipfs:\/\/)/.test(image) ? image : null,
    mediaType: metadataText(e["mediaType"]),
    fields: plain(e)                         ,
  };
}

// --- CIP-68 ------------------------------------------------------------------------------

                                                                   

/** CIP-67 labels as they sit at the front of an asset name: 4 bytes, the label with a checksum. */
const CIP68_PREFIXES                                                               = {
  "000643b0": { label: 100, kind: "reference" },
  "000de140": { label: 222, kind: "nft" },
  "0014df10": { label: 333, kind: "coin" },
  "001bc280": { label: 444, kind: "rich-coin" },
};
const CIP68_REFERENCE_PREFIX = "000643b0";

                         
                
                  
                                               
                  
                                                                                                   
                        
  

/** Is this unit named the CIP-68 way? Then: which kind, and where its details live. */
export function cip68NameOf(unit        )                   {
  const policyId = unit.slice(0, 56);
  const nameHex = unit.slice(56).toLowerCase();
  const found = CIP68_PREFIXES[nameHex.slice(0, 8)];
  if (!found || policyId.length !== 56) return null;
  return { label: found.label, kind: found.kind, nameHex: nameHex.slice(8), referenceUnit: policyId + CIP68_REFERENCE_PREFIX + nameHex.slice(8) };
}

// --- registry-style details (CIP-26) ----------------------------------------------------

/** The registry's own limits (CIP-26), except the logo: ours must fit in one request. */
export const DETAILS_LIMITS = { name: 50, description: 500, tickerMin: 1, tickerMax: 9, url: 250, decimalsMax: 19, logoChars: 48_000 }         ;

                                                                                                                                                      
                                                                                                                                                 

/** A logo or picture kept off chain: a link, or a small picture as a data URI. */
export function isPicture(value        , maxChars        )          {
  if (/^(https:\/\/|ipfs:\/\/)\S{3,250}$/.test(value)) return true;
  return /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(value) && value.length <= maxChars && !/\s/.test(value);
}

/** Check a coin's details to the registry's rules. Empty strings mean "none". */
export function cleanTokenDetails(input                   )                            {
  const ticker = input.ticker?.trim().toUpperCase() || null;
  if (ticker !== null && !new RegExp(`^[A-Z0-9]{${DETAILS_LIMITS.tickerMin},${DETAILS_LIMITS.tickerMax}}$`).test(ticker)) {
    return fail("INVALID_REQUEST", "a ticker is up to 9 capital letters or digits", { field: "ticker" });
  }
  const decimals = input.decimals ?? 0;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > DETAILS_LIMITS.decimalsMax) return fail("INVALID_REQUEST", `decimals is a whole number 0–${DETAILS_LIMITS.decimalsMax}`, { field: "decimals" });
  const description = input.description?.trim() || null;
  if (description !== null && description.length > DETAILS_LIMITS.description) return fail("INVALID_REQUEST", `a description is at most ${DETAILS_LIMITS.description} characters`, { field: "description" });
  const url = input.url?.trim() || null;
  if (url !== null && !(/^https:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$/.test(url) && url.length <= DETAILS_LIMITS.url)) return fail("INVALID_REQUEST", `a link starts with https:// and is at most ${DETAILS_LIMITS.url} characters`, { field: "url" });
  const logo = input.logo?.trim() || null;
  if (logo !== null && !isPicture(logo, DETAILS_LIMITS.logoChars)) return fail("INVALID_REQUEST", "a picture is an https:// or ipfs:// link, or a small image (PNG, JPEG, WebP, GIF or SVG, about 35 KB at most)", { field: "image" });
  return ok({ ticker, decimals, description, url, logo });
}

// --- a policy, in plain terms ----------------------------------------------------------

                        
                                                                                             
          
                                                                               
           
                                                            
            

                           
                   
                                       
                 
                                                                                     
                            
                                                                                
                              
                                                      
                   
                                                                       
                         
  

function flatKeysNeeded(script              )                {
  if (script.type === "sig") return 1;
  if (script.type !== "all" && script.type !== "any" && script.type !== "atLeast") return 0;
  let keys = 0;
  for (const s of script.scripts) {
    if (s.type === "sig") keys += 1;
    else if (s.type !== "before" && s.type !== "after") return null;
  }
  if (script.type === "all") return keys;
  // "any" or "atLeast" with time clauses mixed in cannot be put as "n keys": a time clause may stand in for one.
  if (keys !== script.scripts.length) return null;
  return script.type === "atLeast" ? script.required : 1;
}

/** What a policy allows at `slot`: whose signature it takes, and until when. */
export function policyTerms(script              , slot        )              {
  const keys = keyHashesOf(script);
  const closes = earliestBeforeSlot(script);
  const openNow = policyIsOpenAt(script, slot);
  const simple = script.type === "sig" || (script.type === "all" && script.scripts.every((s) => s.type === "sig" || s.type === "before") && keys.length === 1);
  const dated = simple && script.type === "all" && closes !== undefined;
  // `before` under "all" (or alone) closes the whole script; under "any" another branch may stay open.
  const closesForAll = closes !== undefined && !policyIsOpenAt(script, Number.MAX_SAFE_INTEGER);
  return {
    rule: !simple ? "other" : dated ? "dated" : "open",
    keys,
    keysNeeded: flatKeysNeeded(script),
    closesAtSlot: closesForAll ? closes : null,
    openNow,
    lockedForGood: closesForAll && !openNow && slot >= closes,
  };
}
