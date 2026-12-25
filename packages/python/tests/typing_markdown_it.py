"""Verify type declarations of the optional adapter entry point against the installed package."""

from markdown_it import MarkdownIt
from multimd_table import Options
from multimd_table.markdown_it import multimd_table_plugin

options: Options = {"rowspan": True, "multiline": True}
md = MarkdownIt("commonmark").enable("table").use(multimd_table_plugin, **options)
html: str = md.render("A|B\n-|-\nx|y")
