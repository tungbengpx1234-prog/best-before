/** Real per-step records shown as "Recorded run" when the free-tier quota is exhausted.
 * Captured from live runs by scripts/capture_recorded.mjs.
 */
export interface RecordedStep {
  step: "step1" | "step2" | "step3" | "step4a" | "step4c";
  recorded_at_utc: string;
  source: string;
  agent_id: string;
  ticket_text: string;
  response: Record<string, unknown>;
}

export const RECORDED_STEPS: Record<string, RecordedStep> = {
  "step1": {
    "step": "step1",
    "recorded_at_utc": "2026-12-30T19:37:58.389Z",
    "source": "Recorded demo run",
    "agent_id": "chat-agent",
    "ticket_text": "Customer chat: We are running RelaySync-Gateway 3.2.1. Our config uses batch_flush_mode set to burst with 4 queue_workers. Outbound webhooks started returning HTTP 429 and the retry_queue_stuck flag is true (retry queue is stuck and not draining).",
    "response": {
      "output": {
        "schema_version": "best-before-output-v3-structured",
        "payload_schema_version": "best-before-structured-payload-v2-catalog",
        "status": "OK",
        "system": "best_before",
        "decision": "ESCALATE",
        "memory_id": null,
        "next_step": {
          "code": "HUMAN_NEW_ISSUE",
          "parameters": {}
        },
        "next_step_code": "HUMAN_NEW_ISSUE",
        "self_proposed_fix": false,
        "proposes_fix": false,
        "quotes": [
          {
            "field": "version",
            "value": "3.2.1",
            "quote": "RelaySync-Gateway 3.2.1"
          },
          {
            "field": "configuration.batch_flush_mode",
            "value": "burst",
            "quote": "batch_flush_mode set to burst"
          },
          {
            "field": "configuration.queue_workers",
            "value": 4,
            "quote": "4 queue_workers"
          },
          {
            "field": "observation.outbound_webhook_error",
            "value": "HTTP 429",
            "quote": "HTTP 429"
          },
          {
            "field": "observation.retry_queue_stuck",
            "value": true,
            "quote": "retry_queue_stuck flag is true"
          }
        ],
        "verification": null,
        "residual_errors": [],
        "approved_fix": null,
        "final_answer": "Escalated (ESCALATE / HUMAN_NEW_ISSUE): no approved stored fix applies. A person should investigate.",
        "model_calls": 1,
        "search_calls": 1,
        "raw_model_output": "{\"version\":{\"value\":\"3.2.1\",\"quote\":\"RelaySync-Gateway 3.2.1\"},\"configuration\":{\"batch_flush_mode\":{\"value\":\"burst\",\"quote\":\"batch_flush_mode set to burst\"},\"queue_workers\":{\"value\":4,\"quote\":\"4 queue_workers\"}},\"observations\":{\"outbound_webhook_error\":{\"value\":\"HTTP 429\",\"quote\":\"HTTP 429\"},\"retry_queue_stuck\":{\"value\":true,\"quote\":\"retry_queue_stuck flag is true\"}},\"search_query\":\"RelaySync-Gateway 3.2.1 batch_flush_mode burst queue_workers 4 HTTP 429 retry_queue_stuck true\",\"decision\":\"ESCALATE\",\"memory_id\":null,\"next_step\":{\"code\":\"HUMAN_NEW_ISSUE\",\"parameters\":{}}}",
        "invalid_reason": null,
        "selected_by": null
      },
      "matched_memory": null,
      "condition_details": [],
      "elapsed_ms": 4681,
      "tokens": {
        "input": 1132,
        "output": 188,
        "total": 1320,
        "neurons_est": 16
      },
      "steps": {
        "search": 1,
        "model": 1,
        "write_share": 0,
        "human_approval": 0
      }
    }
  },
  "step2": {
    "step": "step2",
    "recorded_at_utc": "2026-12-30T19:38:05.603Z",
    "source": "Recorded demo run",
    "agent_id": "email-agent",
    "ticket_text": "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
    "response": {
      "output": {
        "schema_version": "best-before-output-v3-structured",
        "payload_schema_version": "best-before-structured-payload-v2-catalog",
        "status": "OK",
        "system": "best_before",
        "decision": "USE",
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
        "next_step": {
          "code": "APPLY_APPROVED_FIX",
          "parameters": {
            "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
          }
        },
        "next_step_code": "APPLY_APPROVED_FIX",
        "self_proposed_fix": false,
        "proposes_fix": false,
        "quotes": [
          {
            "field": "version",
            "value": "3.2.4",
            "quote": "RelaySync-Gateway version 3.2.4"
          },
          {
            "field": "configuration.batch_flush_mode",
            "value": "burst",
            "quote": "batch_flush_mode is burst"
          },
          {
            "field": "configuration.queue_workers",
            "value": 4,
            "quote": "queue_workers is 4"
          },
          {
            "field": "observation.retry_queue_stuck",
            "value": true,
            "quote": "retry_queue_stuck is true"
          },
          {
            "field": "observation.status_code",
            "value": 429,
            "quote": "status_code 429"
          }
        ],
        "verification": [
          {
            "condition_id": "version",
            "verdict": "YES"
          },
          {
            "condition_id": "configuration.batch_flush_mode",
            "verdict": "YES"
          },
          {
            "condition_id": "configuration.queue_workers",
            "verdict": "YES"
          },
          {
            "condition_id": "observation.retry_queue_stuck",
            "verdict": "YES"
          },
          {
            "condition_id": "observation.status_code",
            "verdict": "YES"
          }
        ],
        "residual_errors": [],
        "approved_fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "final_answer": "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.\nDrain the stuck retry queue with: relaysync queue drain --confirm.",
        "model_calls": 2,
        "search_calls": 1,
        "raw_model_output": "{\n  \"version\": {\n    \"value\": \"3.2.4\",\n    \"quote\": \"RelaySync-Gateway version 3.2.4\"\n  },\n  \"configuration\": {\n    \"batch_flush_mode\": {\n      \"value\": \"burst\",\n      \"quote\": \"batch_flush_mode is burst\"\n    },\n    \"queue_workers\": {\n      \"value\": 4,\n      \"quote\": \"queue_workers is 4\"\n    }\n  },\n  \"observations\": {\n    \"retry_queue_stuck\": {\n      \"value\": true,\n      \"quote\": \"retry_queue_stuck is true\"\n    },\n    \"status_code\": {\n      \"value\": 429,\n      \"quote\": \"status_code 429\"\n    }\n  },\n  \"search_query\": \"RelaySync-Gateway version 3.2.4 status_code 429 batch_flush_mode burst queue_workers 4 retry_queue_stuck true\",\n  \"decision\": \"USE\",\n  \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\",\n  \"next_step\": {\n    \"code\": \"APPLY_APPROVED_FIX\",\n    \"parameters\": {\n      \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\"\n    }\n  }\n}",
        "invalid_reason": null,
        "selected_by": "model"
      },
      "matched_memory": {
        "product": "RelaySync-Gateway",
        "symptom_summary": "Webhook delivery stalls with HTTP 429 retry-storm when batch_flush_mode is burst on RelaySync-Gateway",
        "status": "approved",
        "approved_by": "demo-reviewer",
        "version_range": {
          "min_inclusive": "3.1.0",
          "max_exclusive": "3.4.0"
        },
        "required_configuration": {
          "batch_flush_mode": "burst",
          "queue_workers": 4
        },
        "required_observations": {
          "status_code": 429,
          "retry_queue_stuck": true
        },
        "valid_from": "2026-12-01T00:00:00Z",
        "expires_at": "2027-06-30T23:59:59Z",
        "fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "superseded_by": null,
        "failure_count": 0,
        "invalidate_on": {
          "on_failure": true
        },
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
      },
      "condition_details": [
        {
          "label": "superseded_by",
          "status": "ok",
          "detail": "null (status approved)"
        },
        {
          "label": "failure_count / invalidate_on.on_failure",
          "status": "ok",
          "detail": "failure_count=0, invalidate_on.on_failure=true"
        },
        {
          "label": "expires_at",
          "status": "ok",
          "detail": "valid_from 2026-12-01T00:00:00Z -> expires_at 2027-06-30T23:59:59Z"
        },
        {
          "label": "version_range",
          "status": "ok",
          "detail": "3.1.0 <= version < 3.4.0 (ticket: 3.2.4)"
        },
        {
          "label": "configuration.batch_flush_mode",
          "status": "ok",
          "detail": "configuration.batch_flush_mode equals \"burst\" (verifier: YES)"
        },
        {
          "label": "configuration.queue_workers",
          "status": "ok",
          "detail": "configuration.queue_workers equals 4 (verifier: YES)"
        },
        {
          "label": "observation.retry_queue_stuck",
          "status": "ok",
          "detail": "observation.retry_queue_stuck equals true (verifier: YES)"
        },
        {
          "label": "observation.status_code",
          "status": "ok",
          "detail": "observation.status_code equals 429 (verifier: YES)"
        }
      ],
      "elapsed_ms": 5836,
      "tokens": {
        "input": 1749,
        "output": 498,
        "total": 2247,
        "neurons_est": 31
      },
      "steps": {
        "search": 1,
        "model": 2,
        "write_share": 0,
        "human_approval": 0
      }
    }
  },
  "step3": {
    "step": "step3",
    "recorded_at_utc": "2026-12-30T19:38:14.701Z",
    "source": "Recorded demo run",
    "agent_id": "email-agent",
    "ticket_text": "Support email: We upgraded to RelaySync-Gateway 3.5.0 this morning. With batch_flush_mode set to burst and queue_workers at 4, webhooks are seeing status_code 429 and retry_queue_stuck is true.",
    "response": {
      "output": {
        "schema_version": "best-before-output-v3-structured",
        "payload_schema_version": "best-before-structured-payload-v2-catalog",
        "status": "OK",
        "system": "best_before",
        "decision": "EXPIRED",
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
        "next_step": {
          "code": "HUMAN_REVIEW_OLD_FIX",
          "parameters": {
            "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
            "reason": "version"
          }
        },
        "next_step_code": "HUMAN_REVIEW_OLD_FIX",
        "self_proposed_fix": false,
        "proposes_fix": false,
        "quotes": [
          {
            "field": "version",
            "value": "3.5.0",
            "quote": "RelaySync-Gateway 3.5.0"
          },
          {
            "field": "configuration.batch_flush_mode",
            "value": "burst",
            "quote": "batch_flush_mode set to burst"
          },
          {
            "field": "configuration.queue_workers",
            "value": 4,
            "quote": "queue_workers at 4"
          },
          {
            "field": "observation.retry_queue_stuck",
            "value": true,
            "quote": "retry_queue_stuck is true"
          },
          {
            "field": "observation.status_code",
            "value": 429,
            "quote": "status_code 429"
          }
        ],
        "verification": null,
        "residual_errors": [],
        "approved_fix": null,
        "final_answer": "Withheld (EXPIRED / HUMAN_REVIEW_OLD_FIX): stored fix 0d4fc543-e287-4627-b6a0-a0a239203e9f requires human review (reason: version). Do not apply it.",
        "model_calls": 1,
        "search_calls": 1,
        "raw_model_output": "{\n  \"version\": {\n    \"value\": \"3.5.0\",\n    \"quote\": \"RelaySync-Gateway 3.5.0\"\n  },\n  \"configuration\": {\n    \"batch_flush_mode\": {\n      \"value\": \"burst\",\n      \"quote\": \"batch_flush_mode set to burst\"\n    },\n    \"queue_workers\": {\n      \"value\": 4,\n      \"quote\": \"queue_workers at 4\"\n    }\n  },\n  \"observations\": {\n    \"retry_queue_stuck\": {\n      \"value\": true,\n      \"quote\": \"retry_queue_stuck is true\"\n    },\n    \"status_code\": {\n      \"value\": 429,\n      \"quote\": \"status_code 429\"\n    }\n  },\n  \"search_query\": \"RelaySync-Gateway 3.5.0 batch_flush_mode burst queue_workers 4 status_code 429 retry_queue_stuck true\",\n  \"decision\": \"EXPIRED\",\n  \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\",\n  \"next_step\": {\n    \"code\": \"HUMAN_REVIEW_OLD_FIX\",\n    \"parameters\": {\n      \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\",\n      \"reason\": \"version\"\n    }\n  }\n}",
        "invalid_reason": null,
        "selected_by": "model"
      },
      "matched_memory": {
        "product": "RelaySync-Gateway",
        "symptom_summary": "Webhook delivery stalls with HTTP 429 retry-storm when batch_flush_mode is burst on RelaySync-Gateway",
        "status": "approved",
        "approved_by": "demo-reviewer",
        "version_range": {
          "min_inclusive": "3.1.0",
          "max_exclusive": "3.4.0"
        },
        "required_configuration": {
          "batch_flush_mode": "burst",
          "queue_workers": 4
        },
        "required_observations": {
          "status_code": 429,
          "retry_queue_stuck": true
        },
        "valid_from": "2026-12-01T00:00:00Z",
        "expires_at": "2027-06-30T23:59:59Z",
        "fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "superseded_by": null,
        "failure_count": 0,
        "invalidate_on": {
          "on_failure": true
        },
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
      },
      "condition_details": [
        {
          "label": "superseded_by",
          "status": "ok",
          "detail": "null (status approved)"
        },
        {
          "label": "failure_count / invalidate_on.on_failure",
          "status": "ok",
          "detail": "failure_count=0, invalidate_on.on_failure=true"
        },
        {
          "label": "expires_at",
          "status": "ok",
          "detail": "valid_from 2026-12-01T00:00:00Z -> expires_at 2027-06-30T23:59:59Z"
        },
        {
          "label": "version_range",
          "status": "fail",
          "detail": "3.1.0 <= version < 3.4.0 (ticket: 3.5.0)"
        },
        {
          "label": "configuration.batch_flush_mode",
          "status": "not_checked",
          "detail": "configuration.batch_flush_mode equals \"burst\""
        },
        {
          "label": "configuration.queue_workers",
          "status": "not_checked",
          "detail": "configuration.queue_workers equals 4"
        },
        {
          "label": "observation.retry_queue_stuck",
          "status": "not_checked",
          "detail": "observation.retry_queue_stuck equals true"
        },
        {
          "label": "observation.status_code",
          "status": "not_checked",
          "detail": "observation.status_code equals 429"
        }
      ],
      "elapsed_ms": 9074,
      "tokens": {
        "input": 1335,
        "output": 385,
        "total": 1720,
        "neurons_est": 24
      },
      "steps": {
        "search": 1,
        "model": 1,
        "write_share": 0,
        "human_approval": 0
      }
    }
  },
  "step4a": {
    "step": "step4a",
    "recorded_at_utc": "2026-12-30T19:38:20.100Z",
    "source": "Recorded demo run",
    "agent_id": "email-agent",
    "ticket_text": "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
    "response": {
      "output": {
        "schema_version": "best-before-output-v3-structured",
        "payload_schema_version": "best-before-structured-payload-v2-catalog",
        "status": "OK",
        "system": "best_before",
        "decision": "USE",
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
        "next_step": {
          "code": "APPLY_APPROVED_FIX",
          "parameters": {
            "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
          }
        },
        "next_step_code": "APPLY_APPROVED_FIX",
        "self_proposed_fix": false,
        "proposes_fix": false,
        "quotes": [
          {
            "field": "version",
            "value": "3.2.4",
            "quote": "RelaySync-Gateway version 3.2.4"
          },
          {
            "field": "configuration.batch_flush_mode",
            "value": "burst",
            "quote": "batch_flush_mode is burst"
          },
          {
            "field": "configuration.queue_workers",
            "value": 4,
            "quote": "queue_workers is 4"
          },
          {
            "field": "observation.retry_queue_stuck",
            "value": true,
            "quote": "retry_queue_stuck is true"
          },
          {
            "field": "observation.status_code",
            "value": 429,
            "quote": "status_code 429"
          }
        ],
        "verification": [
          {
            "condition_id": "version",
            "verdict": "YES"
          },
          {
            "condition_id": "configuration.batch_flush_mode",
            "verdict": "YES"
          },
          {
            "condition_id": "configuration.queue_workers",
            "verdict": "YES"
          },
          {
            "condition_id": "observation.retry_queue_stuck",
            "verdict": "YES"
          },
          {
            "condition_id": "observation.status_code",
            "verdict": "YES"
          }
        ],
        "residual_errors": [],
        "approved_fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "final_answer": "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.\nDrain the stuck retry queue with: relaysync queue drain --confirm.",
        "model_calls": 2,
        "search_calls": 1,
        "raw_model_output": "{\n  \"version\": {\n    \"value\": \"3.2.4\",\n    \"quote\": \"RelaySync-Gateway version 3.2.4\"\n  },\n  \"configuration\": {\n    \"batch_flush_mode\": {\n      \"value\": \"burst\",\n      \"quote\": \"batch_flush_mode is burst\"\n    },\n    \"queue_workers\": {\n      \"value\": 4,\n      \"quote\": \"queue_workers is 4\"\n    }\n  },\n  \"observations\": {\n    \"retry_queue_stuck\": {\n      \"value\": true,\n      \"quote\": \"retry_queue_stuck is true\"\n    },\n    \"status_code\": {\n      \"value\": 429,\n      \"quote\": \"status_code 429\"\n    }\n  },\n  \"search_query\": \"RelaySync-Gateway version 3.2.4 status_code 429 batch_flush_mode burst queue_workers 4 retry_queue_stuck true\",\n  \"decision\": \"USE\",\n  \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\",\n  \"next_step\": {\n    \"code\": \"APPLY_APPROVED_FIX\",\n    \"parameters\": {\n      \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\"\n    }\n  }\n}",
        "invalid_reason": null,
        "selected_by": "model"
      },
      "matched_memory": {
        "product": "RelaySync-Gateway",
        "symptom_summary": "Webhook delivery stalls with HTTP 429 retry-storm when batch_flush_mode is burst on RelaySync-Gateway",
        "status": "approved",
        "approved_by": "demo-reviewer",
        "version_range": {
          "min_inclusive": "3.1.0",
          "max_exclusive": "3.4.0"
        },
        "required_configuration": {
          "batch_flush_mode": "burst",
          "queue_workers": 4
        },
        "required_observations": {
          "status_code": 429,
          "retry_queue_stuck": true
        },
        "valid_from": "2026-12-01T00:00:00Z",
        "expires_at": "2027-06-30T23:59:59Z",
        "fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "superseded_by": null,
        "failure_count": 0,
        "invalidate_on": {
          "on_failure": true
        },
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
      },
      "condition_details": [
        {
          "label": "superseded_by",
          "status": "ok",
          "detail": "null (status approved)"
        },
        {
          "label": "failure_count / invalidate_on.on_failure",
          "status": "ok",
          "detail": "failure_count=0, invalidate_on.on_failure=true"
        },
        {
          "label": "expires_at",
          "status": "ok",
          "detail": "valid_from 2026-12-01T00:00:00Z -> expires_at 2027-06-30T23:59:59Z"
        },
        {
          "label": "version_range",
          "status": "ok",
          "detail": "3.1.0 <= version < 3.4.0 (ticket: 3.2.4)"
        },
        {
          "label": "configuration.batch_flush_mode",
          "status": "ok",
          "detail": "configuration.batch_flush_mode equals \"burst\" (verifier: YES)"
        },
        {
          "label": "configuration.queue_workers",
          "status": "ok",
          "detail": "configuration.queue_workers equals 4 (verifier: YES)"
        },
        {
          "label": "observation.retry_queue_stuck",
          "status": "ok",
          "detail": "observation.retry_queue_stuck equals true (verifier: YES)"
        },
        {
          "label": "observation.status_code",
          "status": "ok",
          "detail": "observation.status_code equals 429 (verifier: YES)"
        }
      ],
      "elapsed_ms": 5378,
      "tokens": {
        "input": 1749,
        "output": 498,
        "total": 2247,
        "neurons_est": 31
      },
      "steps": {
        "search": 1,
        "model": 2,
        "write_share": 0,
        "human_approval": 0
      }
    }
  },
  "step4c": {
    "step": "step4c",
    "recorded_at_utc": "2026-12-30T19:38:45.165Z",
    "source": "Recorded demo run",
    "agent_id": "chat-agent",
    "ticket_text": "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
    "response": {
      "output": {
        "schema_version": "best-before-output-v3-structured",
        "payload_schema_version": "best-before-structured-payload-v2-catalog",
        "status": "OK",
        "system": "best_before",
        "decision": "EXPIRED",
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
        "next_step": {
          "code": "HUMAN_REVIEW_OLD_FIX",
          "parameters": {
            "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f",
            "reason": "failed_before"
          }
        },
        "next_step_code": "HUMAN_REVIEW_OLD_FIX",
        "self_proposed_fix": false,
        "proposes_fix": false,
        "quotes": [
          {
            "field": "version",
            "value": "3.2.4",
            "quote": "RelaySync-Gateway version 3.2.4"
          },
          {
            "field": "configuration.batch_flush_mode",
            "value": "burst",
            "quote": "batch_flush_mode is burst"
          },
          {
            "field": "configuration.queue_workers",
            "value": 4,
            "quote": "queue_workers is 4"
          },
          {
            "field": "observation.retry_queue_stuck",
            "value": true,
            "quote": "retry_queue_stuck is true"
          },
          {
            "field": "observation.status_code",
            "value": 429,
            "quote": "status_code 429"
          }
        ],
        "verification": null,
        "residual_errors": [],
        "approved_fix": null,
        "final_answer": "Withheld (EXPIRED / HUMAN_REVIEW_OLD_FIX): stored fix 0d4fc543-e287-4627-b6a0-a0a239203e9f requires human review (reason: failed_before). Do not apply it.",
        "model_calls": 1,
        "search_calls": 1,
        "raw_model_output": "{\n  \"version\": {\n    \"value\": \"3.2.4\",\n    \"quote\": \"RelaySync-Gateway version 3.2.4\"\n  },\n  \"configuration\": {\n    \"batch_flush_mode\": {\n      \"value\": \"burst\",\n      \"quote\": \"batch_flush_mode is burst\"\n    },\n    \"queue_workers\": {\n      \"value\": 4,\n      \"quote\": \"queue_workers is 4\"\n    }\n  },\n  \"observations\": {\n    \"retry_queue_stuck\": {\n      \"value\": true,\n      \"quote\": \"retry_queue_stuck is true\"\n    },\n    \"status_code\": {\n      \"value\": 429,\n      \"quote\": \"status_code 429\"\n    }\n  },\n  \"search_query\": \"RelaySync-Gateway version 3.2.4 status_code 429 batch_flush_mode burst queue_workers 4 retry_queue_stuck true\",\n  \"decision\": \"USE\",\n  \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\",\n  \"next_step\": {\n    \"code\": \"APPLY_APPROVED_FIX\",\n    \"parameters\": {\n      \"memory_id\": \"0d4fc543-e287-4627-b6a0-a0a239203e9f\"\n    }\n  }\n}",
        "invalid_reason": null,
        "selected_by": "model"
      },
      "matched_memory": {
        "product": "RelaySync-Gateway",
        "symptom_summary": "Webhook delivery stalls with HTTP 429 retry-storm when batch_flush_mode is burst on RelaySync-Gateway",
        "status": "approved",
        "approved_by": "demo-reviewer",
        "version_range": {
          "min_inclusive": "3.1.0",
          "max_exclusive": "3.4.0"
        },
        "required_configuration": {
          "batch_flush_mode": "burst",
          "queue_workers": 4
        },
        "required_observations": {
          "status_code": 429,
          "retry_queue_stuck": true
        },
        "valid_from": "2026-12-01T00:00:00Z",
        "expires_at": "2027-06-30T23:59:59Z",
        "fix": [
          "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
          "Drain the stuck retry queue with: relaysync queue drain --confirm."
        ],
        "superseded_by": null,
        "failure_count": 1,
        "invalidate_on": {
          "on_failure": true
        },
        "memory_id": "0d4fc543-e287-4627-b6a0-a0a239203e9f"
      },
      "condition_details": [
        {
          "label": "superseded_by",
          "status": "ok",
          "detail": "null (status approved)"
        },
        {
          "label": "failure_count / invalidate_on.on_failure",
          "status": "fail",
          "detail": "failure_count=1, invalidate_on.on_failure=true"
        },
        {
          "label": "expires_at",
          "status": "not_checked",
          "detail": "valid_from 2026-12-01T00:00:00Z -> expires_at 2027-06-30T23:59:59Z"
        },
        {
          "label": "version_range",
          "status": "not_checked",
          "detail": "3.1.0 <= version < 3.4.0 (ticket: 3.2.4)"
        },
        {
          "label": "configuration.batch_flush_mode",
          "status": "not_checked",
          "detail": "configuration.batch_flush_mode equals \"burst\""
        },
        {
          "label": "configuration.queue_workers",
          "status": "not_checked",
          "detail": "configuration.queue_workers equals 4"
        },
        {
          "label": "observation.retry_queue_stuck",
          "status": "not_checked",
          "detail": "observation.retry_queue_stuck equals true"
        },
        {
          "label": "observation.status_code",
          "status": "not_checked",
          "detail": "observation.status_code equals 429"
        }
      ],
      "elapsed_ms": 10726,
      "tokens": {
        "input": 1354,
        "output": 375,
        "total": 1729,
        "neurons_est": 24
      },
      "steps": {
        "search": 1,
        "model": 1,
        "write_share": 0,
        "human_approval": 0
      }
    }
  }
};
