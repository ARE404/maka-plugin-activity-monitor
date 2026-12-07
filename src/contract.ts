/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

export type ActivitySortField = 'cpu' | 'memory' | 'name' | 'pid';
export type ActivitySortOrder = 'desc' | 'asc';
export type ActivityProtectedReason = 'system' | 'selfProcess' | 'ancestor';
export type ActivityStopMode = 'terminate' | 'forceQuit';
export type ActivityStopOutcome =
  | 'signaled'
  | 'protected'
  | 'notFound'
  | 'permissionDenied'
  | 'identityMismatch'
  | 'failed';

export interface ActivityProcess {
  pid: number;
  ppid: number;
  name: string;
  command: string;
  user: string;
  state: string;
  cpuPercent: number;
  memoryBytes: number;
  startToken?: string | null;
  protected: boolean;
  protectedReason?: ActivityProtectedReason | null;
}

export interface ActivityOverview {
  cpuPercent: number;
  cpuCores: number;
  loadAvg1m?: number | null;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryPercent: number;
  processCount: number;
  sampledAtMs: number;
  platform: string;
}

export interface ActivitySnapshotInput {
  sortBy?: ActivitySortField | null;
  sortOrder?: ActivitySortOrder | null;
  query?: string | null;
  limit?: number | null;
}

export interface ActivitySnapshotOutput {
  overview: ActivityOverview;
  processes: ActivityProcess[];
  totalMatched: number;
}

export interface ActivityStopInput {
  pid: number;
  mode: ActivityStopMode;
  expectedName?: string | null;
  expectedStartToken?: string | null;
}

export interface ActivityStopOutput {
  pid: number;
  mode: ActivityStopMode;
  outcome: ActivityStopOutcome;
  protectedReason?: ActivityProtectedReason | null;
  detail?: string | null;
}

export const ACTIVITY_MONITOR_CONTRACT = {
  "name": "maka.activity_monitor.ActivityMonitor",
  "version": 1,
  "transport": "remote",
  "interface": {
    "kind": "service",
    "methods": {
      "snapshot": {
        "mode": "query",
        "input": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ActivityMonitorSnapshotInput",
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "sortBy": {
              "anyOf": [
                {
                  "$ref": "#/$defs/ActivityMonitorSortField"
                },
                {
                  "type": "null"
                }
              ],
              "default": null
            },
            "sortOrder": {
              "anyOf": [
                {
                  "$ref": "#/$defs/ActivityMonitorSortOrder"
                },
                {
                  "type": "null"
                }
              ],
              "default": null
            },
            "query": {
              "type": [
                "string",
                "null"
              ],
              "default": null
            },
            "limit": {
              "type": [
                "integer",
                "null"
              ],
              "format": "uint32",
              "minimum": 0,
              "default": null
            }
          },
          "$defs": {
            "ActivityMonitorSortField": {
              "type": "string",
              "enum": [
                "cpu",
                "memory",
                "name",
                "pid"
              ]
            },
            "ActivityMonitorSortOrder": {
              "type": "string",
              "enum": [
                "desc",
                "asc"
              ]
            }
          }
        },
        "output": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ActivityMonitorSnapshotOutput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "overview",
            "processes",
            "totalMatched"
          ],
          "properties": {
            "overview": {
              "$ref": "#/$defs/ActivityMonitorSystemOverview"
            },
            "processes": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/ActivityMonitorProcessInfo"
              }
            },
            "totalMatched": {
              "type": "integer",
              "format": "uint32",
              "minimum": 0
            }
          },
          "$defs": {
            "ActivityMonitorSystemOverview": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "cpuPercent",
                "cpuCores",
                "memoryUsedBytes",
                "memoryTotalBytes",
                "memoryPercent",
                "processCount",
                "sampledAtMs",
                "platform"
              ],
              "properties": {
                "cpuPercent": {
                  "type": "number",
                  "format": "float"
                },
                "cpuCores": {
                  "type": "integer",
                  "format": "uint32",
                  "minimum": 0
                },
                "loadAvg1m": {
                  "type": [
                    "number",
                    "null"
                  ],
                  "format": "float"
                },
                "memoryUsedBytes": {
                  "type": "integer",
                  "format": "uint64",
                  "minimum": 0
                },
                "memoryTotalBytes": {
                  "type": "integer",
                  "format": "uint64",
                  "minimum": 0
                },
                "memoryPercent": {
                  "type": "number",
                  "format": "float"
                },
                "processCount": {
                  "type": "integer",
                  "format": "uint32",
                  "minimum": 0
                },
                "sampledAtMs": {
                  "type": "integer",
                  "format": "uint64",
                  "minimum": 0
                },
                "platform": {
                  "type": "string"
                }
              }
            },
            "ActivityMonitorProcessInfo": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "pid",
                "ppid",
                "name",
                "command",
                "user",
                "state",
                "cpuPercent",
                "memoryBytes",
                "protected"
              ],
              "properties": {
                "pid": {
                  "type": "integer",
                  "format": "uint32",
                  "minimum": 0
                },
                "ppid": {
                  "type": "integer",
                  "format": "uint32",
                  "minimum": 0
                },
                "name": {
                  "type": "string"
                },
                "command": {
                  "type": "string"
                },
                "user": {
                  "type": "string"
                },
                "state": {
                  "type": "string"
                },
                "cpuPercent": {
                  "type": "number",
                  "format": "float"
                },
                "memoryBytes": {
                  "type": "integer",
                  "format": "uint64",
                  "minimum": 0
                },
                "startToken": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "protected": {
                  "type": "boolean"
                },
                "protectedReason": {
                  "anyOf": [
                    {
                      "$ref": "#/$defs/ActivityMonitorProtectedReason"
                    },
                    {
                      "type": "null"
                    }
                  ]
                }
              }
            },
            "ActivityMonitorProtectedReason": {
              "type": "string",
              "enum": [
                "system",
                "selfProcess",
                "ancestor"
              ]
            }
          }
        },
        "resources": {}
      },
      "stop": {
        "mode": "mutation",
        "input": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ActivityMonitorStopInput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "pid",
            "mode"
          ],
          "properties": {
            "pid": {
              "type": "integer",
              "format": "uint32",
              "minimum": 0
            },
            "mode": {
              "$ref": "#/$defs/ActivityMonitorStopMode"
            },
            "expectedName": {
              "type": [
                "string",
                "null"
              ],
              "default": null
            },
            "expectedStartToken": {
              "type": [
                "string",
                "null"
              ],
              "default": null
            }
          },
          "$defs": {
            "ActivityMonitorStopMode": {
              "type": "string",
              "enum": [
                "terminate",
                "forceQuit"
              ]
            }
          }
        },
        "output": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ActivityMonitorStopOutput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "pid",
            "mode",
            "outcome"
          ],
          "properties": {
            "pid": {
              "type": "integer",
              "format": "uint32",
              "minimum": 0
            },
            "mode": {
              "$ref": "#/$defs/ActivityMonitorStopMode"
            },
            "outcome": {
              "$ref": "#/$defs/ActivityMonitorStopOutcome"
            },
            "protectedReason": {
              "anyOf": [
                {
                  "$ref": "#/$defs/ActivityMonitorProtectedReason"
                },
                {
                  "type": "null"
                }
              ]
            },
            "detail": {
              "type": [
                "string",
                "null"
              ]
            }
          },
          "$defs": {
            "ActivityMonitorStopMode": {
              "type": "string",
              "enum": [
                "terminate",
                "forceQuit"
              ]
            },
            "ActivityMonitorStopOutcome": {
              "type": "string",
              "enum": [
                "signaled",
                "protected",
                "notFound",
                "permissionDenied",
                "identityMismatch",
                "failed"
              ]
            },
            "ActivityMonitorProtectedReason": {
              "type": "string",
              "enum": [
                "system",
                "selfProcess",
                "ancestor"
              ]
            }
          }
        },
        "resources": {}
      }
    }
  }
} as const;
