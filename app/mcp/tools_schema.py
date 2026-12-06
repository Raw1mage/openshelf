"""Declarative JSON Schema definitions for all 10 OpenShelf MCP tools."""

from __future__ import annotations

from typing import Any, Dict, List, Optional


TOOL_DEFINITIONS: List[Dict[str, Any]] = [
    {
        "name": "search_books",
        "description": (
            "Search OpenShelf local library and optional live remote Libgen mirrors, "
            "with mechanical edition deduplication and explicit remote_status reporting."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search keywords (title, author, ISBN, or full-text)."},
                "include_remote": {"type": "boolean", "default": True, "description": "Include live remote mirror search."},
                "dedupe": {"type": "boolean", "default": True, "description": "Cluster same-work editions and recommend best."},
                "page": {"type": "integer", "minimum": 1, "default": 1},
                "page_size": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20},
            },
            "required": ["query"],
        },
    },
    {
        "name": "get_book_detail",
        "description": "Retrieve full metadata, availability tier, formats, identifiers, and parsed chapter/TOC list for a work.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "work_id": {"type": "string", "description": "OpenShelf work_id."},
            },
            "required": ["work_id"],
        },
    },
    {
        "name": "list_library",
        "description": "Browse local OpenShelf library works with optional keyword query or category_id filter.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"], "default": None, "description": "Optional FTS5 search query."},
                "category_id": {"type": ["string", "null"], "default": None, "description": "Optional category_id filter."},
                "page": {"type": "integer", "minimum": 1, "default": 1},
                "page_size": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20},
            },
            "required": [],
        },
    },
    {
        "name": "read_book_content",
        "description": "Read parsed book text or a specific chapter/section with safe character chunking bounds.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "work_id": {"type": "string", "description": "OpenShelf work_id."},
                "section_index": {"type": ["integer", "null"], "minimum": 0, "default": None, "description": "0-based chapter/section index."},
                "start_char": {"type": "integer", "minimum": 0, "default": 0, "description": "Character offset within selected text."},
                "max_chars": {"type": "integer", "minimum": 1, "maximum": 50000, "default": 12000, "description": "Maximum characters to return."},
            },
            "required": ["work_id"],
        },
    },
    {
        "name": "search_in_book",
        "description": "Search within a local book's parsed content returning matching snippets and character/line locations.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "work_id": {"type": "string", "description": "OpenShelf work_id."},
                "query": {"type": "string", "description": "Keyword or phrase to locate inside the book."},
                "max_matches": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20},
            },
            "required": ["work_id", "query"],
        },
    },
    {
        "name": "download_book",
        "description": "Enqueue a remote book download by MD5 with optional collection assignment and bounded wait (up to 30s).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "md5": {"type": "string", "description": "32-char MD5 hash of the remote book."},
                "title": {"type": "string", "default": ""},
                "authors": {"type": "string", "default": ""},
                "year": {"type": ["integer", "null"], "default": None},
                "extension": {"type": "string", "default": ""},
                "size_bytes": {"type": ["integer", "null"], "default": None},
                "collection_id": {"type": ["string", "null"], "default": None},
                "wait_seconds": {"type": "number", "minimum": 0, "maximum": 30, "default": 0},
            },
            "required": ["md5"],
        },
    },
    {
        "name": "get_download_status",
        "description": "Query status of a single download job by job_id or inspect the full download queue.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "job_id": {"type": ["string", "null"], "default": None, "description": "Optional download job_id."},
            },
            "required": [],
        },
    },
    {
        "name": "export_book_file",
        "description": (
            "Export a local book's original PDF/EPUB file. Over stdio, downloads the file to output_path "
            "(defaulting to $XDG_CACHE_HOME/scratch/openshelf-exports/<safe_filename>) and returns file metadata + sha256."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "work_id": {"type": "string", "description": "OpenShelf work_id."},
                "output_path": {"type": ["string", "null"], "default": None, "description": "Optional local destination path (stdio bridge)."},
            },
            "required": ["work_id"],
        },
    },
    {
        "name": "list_collections",
        "description": "List all user collections/bookshelves with item counts.",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "required": [],
        },
    },
    {
        "name": "manage_collection",
        "description": "Create, rename, delete, list works in, add a work to, or remove a work from a collection.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["create", "rename", "delete", "add_work", "remove_work", "list_works"],
                    "description": "Collection management action.",
                },
                "collection_id": {"type": ["string", "null"], "default": None},
                "name": {"type": ["string", "null"], "default": None},
                "description": {"type": ["string", "null"], "default": None},
                "work_id": {"type": ["string", "null"], "default": None},
            },
            "required": ["action"],
        },
    },
]

TOOL_NAMES = {tool["name"] for tool in TOOL_DEFINITIONS}


class ToolExecutionError(Exception):
    """Domain/validation failure surfaced as MCP ``isError: true``."""

    def __init__(self, message: str, code: str = "TOOL_ERROR"):
        super().__init__(message)
        self.message = message
        self.code = code


def get_tool_definition(name: str) -> Optional[Dict[str, Any]]:
    """Return tool schema definition by name, or None if not found."""
    for tool in TOOL_DEFINITIONS:
        if tool["name"] == name:
            return tool
    return None
