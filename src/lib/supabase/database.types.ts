// Gegenereerd uit het schema van je tracker-project met
// `generate_typescript_types`. Niet met de hand bewerken: draai het opnieuw na een
// migratie. Zo zijn alle queries getypeerd tegen het werkelijke schema.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      comments: {
        Row: {
          author_id: string | null
          author_name: string | null
          body: string
          created_at: string
          id: string
          issue_number: number
          external_id: string | null
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          author_name?: string | null
          body: string
          created_at?: string
          id?: string
          issue_number: number
          external_id?: string | null
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          author_name?: string | null
          body?: string
          created_at?: string
          id?: string
          issue_number?: number
          external_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "comments_issue_number_fkey"
            columns: ["issue_number"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
        ]
      }
      issue_labels: {
        Row: {
          issue_number: number
          label_id: string
        }
        Insert: {
          issue_number: number
          label_id: string
        }
        Update: {
          issue_number?: number
          label_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "issue_labels_issue_number_fkey"
            columns: ["issue_number"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
          {
            foreignKeyName: "issue_labels_label_id_fkey"
            columns: ["label_id"]
            isOneToOne: false
            referencedRelation: "labels"
            referencedColumns: ["id"]
          },
        ]
      }
      issues: {
        Row: {
          assignee_id: string | null
          canceled_at: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string
          follow_up_on: string | null
          import_meta: Json | null
          external_id: string | null
          number: number
          parent_number: number | null
          priority: number
          status: Database["public"]["Enums"]["issue_status"]
          title: string
          updated_at: string
          waiting_on: string | null
        }
        Insert: {
          assignee_id?: string | null
          canceled_at?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string
          follow_up_on?: string | null
          import_meta?: Json | null
          external_id?: string | null
          number?: number
          parent_number?: number | null
          priority?: number
          status?: Database["public"]["Enums"]["issue_status"]
          title: string
          updated_at?: string
          waiting_on?: string | null
        }
        Update: {
          assignee_id?: string | null
          canceled_at?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string
          follow_up_on?: string | null
          import_meta?: Json | null
          external_id?: string | null
          number?: number
          parent_number?: number | null
          priority?: number
          status?: Database["public"]["Enums"]["issue_status"]
          title?: string
          updated_at?: string
          waiting_on?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "issues_assignee_id_fkey"
            columns: ["assignee_id"]
            isOneToOne: false
            referencedRelation: "members"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "issues_parent_number_fkey"
            columns: ["parent_number"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
        ]
      }
      labels: {
        Row: {
          color: string | null
          created_at: string
          description: string | null
          id: string
          external_id: string | null
          name: string
        }
        Insert: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          external_id?: string | null
          name: string
        }
        Update: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          external_id?: string | null
          name?: string
        }
        Relationships: []
      }
      members: {
        Row: {
          created_at: string
          display_name: string
          email: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          display_name: string
          email?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          display_name?: string
          email?: string | null
          user_id?: string
        }
        Relationships: []
      }
      oauth_grants: {
        Row: {
          client_id: string
          client_name: string | null
          created_at: string
          id: string
          redirect_uris: string
          user_id: string
        }
        Insert: {
          client_id: string
          client_name?: string | null
          created_at?: string
          id?: string
          redirect_uris: string
          user_id?: string
        }
        Update: {
          client_id?: string
          client_name?: string | null
          created_at?: string
          id?: string
          redirect_uris?: string
          user_id?: string
        }
        Relationships: []
      }
      relations: {
        Row: {
          created_at: string
          from_issue: number
          id: string
          external_id: string | null
          to_issue: number
          type: Database["public"]["Enums"]["relation_type"]
        }
        Insert: {
          created_at?: string
          from_issue: number
          id?: string
          external_id?: string | null
          to_issue: number
          type: Database["public"]["Enums"]["relation_type"]
        }
        Update: {
          created_at?: string
          from_issue?: number
          id?: string
          external_id?: string | null
          to_issue?: number
          type?: Database["public"]["Enums"]["relation_type"]
        }
        Relationships: [
          {
            foreignKeyName: "relations_from_issue_fkey"
            columns: ["from_issue"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
          {
            foreignKeyName: "relations_to_issue_fkey"
            columns: ["to_issue"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
        ]
      }
      release_issues: {
        Row: {
          added_at: string
          issue_number: number
          release_id: string
        }
        Insert: {
          added_at?: string
          issue_number: number
          release_id: string
        }
        Update: {
          added_at?: string
          issue_number?: number
          release_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "release_issues_issue_number_fkey"
            columns: ["issue_number"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["number"]
          },
          {
            foreignKeyName: "release_issues_release_id_fkey"
            columns: ["release_id"]
            isOneToOne: false
            referencedRelation: "releases"
            referencedColumns: ["id"]
          },
        ]
      }
      releases: {
        Row: {
          candidate_sha: string
          created_at: string
          created_by: string | null
          gate: string
          id: string
          live_sha: string | null
          notes: string
          promoted_at: string | null
          repo: string
          status: Database["public"]["Enums"]["release_status"]
          updated_at: string
          verified_at: string | null
        }
        Insert: {
          candidate_sha: string
          created_at?: string
          created_by?: string | null
          gate?: string
          id?: string
          live_sha?: string | null
          notes?: string
          promoted_at?: string | null
          repo: string
          status?: Database["public"]["Enums"]["release_status"]
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          candidate_sha?: string
          created_at?: string
          created_by?: string | null
          gate?: string
          id?: string
          live_sha?: string | null
          notes?: string
          promoted_at?: string | null
          repo?: string
          status?: Database["public"]["Enums"]["release_status"]
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      close_release_issues: {
        Args: { p_release_id: string }
        Returns: number[]
      }
      save_issue: {
        Args: {
          p_description?: string
          p_expected_updated_at?: string
          p_labels_add?: string[]
          p_labels_remove?: string[]
          p_labels_set?: string[]
          p_number?: number
          p_priority?: number
          p_relations_add?: Json
          p_relations_remove?: Json
          p_status?: Database["public"]["Enums"]["issue_status"]
          p_title?: string
        }
        Returns: number
      }
      save_issue_v2: {
        Args: {
          p_assignee?: string
          p_clear_assignee?: boolean
          p_clear_parent?: boolean
          p_description?: string
          p_expected_updated_at?: string
          p_follow_up_on?: string
          p_labels_add?: string[]
          p_labels_remove?: string[]
          p_labels_set?: string[]
          p_number?: number
          p_parent?: number
          p_priority?: number
          p_relations_add?: Json
          p_relations_remove?: Json
          p_status?: Database["public"]["Enums"]["issue_status"]
          p_title?: string
          p_waiting_on?: string
        }
        Returns: number
      }
      save_release: {
        Args: {
          p_candidate_sha?: string
          p_expected_updated_at?: string
          p_gate?: string
          p_id?: string
          p_issues_add?: number[]
          p_issues_remove?: number[]
          p_issues_set?: number[]
          p_live_sha?: string
          p_notes?: string
          p_repo?: string
          p_status?: Database["public"]["Enums"]["release_status"]
        }
        Returns: string
      }
      search_issues: {
        Args: {
          p_after_number?: number
          p_after_updated_at?: string
          p_label_id?: string
          p_limit?: number
          p_priority?: number
          p_query?: string
          p_statuses?: Database["public"]["Enums"]["issue_status"][]
        }
        Returns: {
          assignee_id: string | null
          canceled_at: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string
          follow_up_on: string | null
          import_meta: Json | null
          external_id: string | null
          number: number
          parent_number: number | null
          priority: number
          status: Database["public"]["Enums"]["issue_status"]
          title: string
          updated_at: string
          waiting_on: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "issues"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      search_issues_v2: {
        Args: {
          p_after_number?: number
          p_after_updated_at?: string
          p_assignee?: string
          p_created_by?: string
          p_follow_up_due?: string
          p_label_id?: string
          p_limit?: number
          p_parent?: number
          p_priority?: number
          p_query?: string
          p_statuses?: Database["public"]["Enums"]["issue_status"][]
          p_unassigned?: boolean
        }
        Returns: {
          assignee_id: string | null
          canceled_at: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string
          follow_up_on: string | null
          import_meta: Json | null
          external_id: string | null
          number: number
          parent_number: number | null
          priority: number
          status: Database["public"]["Enums"]["issue_status"]
          title: string
          updated_at: string
          waiting_on: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "issues"
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
    Enums: {
      issue_status:
        | "backlog"
        | "todo"
        | "in_progress"
        | "waiting"
        | "merged"
        | "done"
        | "canceled"
      relation_type: "blocks" | "related" | "duplicate"
      release_status:
        | "kandidaat"
        | "wacht_op_gate"
        | "gepromoveerd"
        | "geverifieerd"
        | "vervangen"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

export const Constants = {
  public: {
    Enums: {
      issue_status: [
        "backlog",
        "todo",
        "in_progress",
        "waiting",
        "merged",
        "done",
        "canceled",
      ],
      relation_type: ["blocks", "related", "duplicate"],
      release_status: [
        "kandidaat",
        "wacht_op_gate",
        "gepromoveerd",
        "geverifieerd",
        "vervangen",
      ],
    },
  },
} as const
