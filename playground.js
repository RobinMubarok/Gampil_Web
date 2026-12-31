(() => {
    const editor = document.getElementById("gampil-code");
    const lineNumbers = document.getElementById("line-numbers");
    const runButton = document.getElementById("run-button");
    const runStatus = document.getElementById("run-status");
    const statusIndicator = document.getElementById("status-indicator");
    const outputState = document.getElementById("output-state");
    const runOutput = document.getElementById("run-output");
    const connectionState = document.getElementById("connection-state");
    const syntaxStatus = document.getElementById("syntax-status");
    const isGitHubPages = location.hostname.endsWith(".github.io");
    let highlightSource = (source) => escapeHtml(source);

    function escapeHtml(value) {
        return value.replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);
    }

    function createGrammarHighlighter(grammar) {
        if (!grammar || !Array.isArray(grammar.patterns) || !grammar.repository) {
            throw new Error("File grammar Gampil tidak memiliki pola TextMate yang valid.");
        }

        function compileRule(rule) {
            return {
                scope: rule.name || "",
                match: rule.match ? new RegExp(rule.match, "my") : null,
                begin: rule.begin ? new RegExp(rule.begin, "my") : null,
                end: rule.end ? new RegExp(rule.end, "my") : null,
                nested: (rule.patterns || [])
                    .filter((nestedRule) => nestedRule.match || nestedRule.begin)
                    .map(compileRule)
            };
        }

        const rules = grammar.patterns.flatMap((pattern) => {
            if (!pattern.include || !pattern.include.startsWith("#")) {
                throw new Error(`Pola grammar tidak didukung: ${pattern.include || "tanpa include"}`);
            }
            const repositoryEntry = grammar.repository[pattern.include.slice(1)];
            if (!repositoryEntry || !Array.isArray(repositoryEntry.patterns)) {
                throw new Error(`Bagian grammar tidak ditemukan: ${pattern.include}`);
            }
            return repositoryEntry.patterns.map(compileRule);
        });

        function matchAt(expression, source, index) {
            if (!expression) return null;
            expression.lastIndex = index;
            return expression.exec(source);
        }

        function classForScope(scope) {
            if (scope.startsWith("comment.")) return "syntax-comment";
            if (scope.startsWith("string.")) return "syntax-string";
            if (scope.startsWith("constant.character.escape.")) return "syntax-escape";
            if (scope.startsWith("constant.numeric.")) return "syntax-number";
            if (scope.startsWith("constant.language.")) return "syntax-keyword";
            if (scope.startsWith("entity.name.type.")) return "syntax-type";
            if (scope.startsWith("entity.name.function.")) return "syntax-function";
            if (scope.startsWith("support.function.assembly.")) return "syntax-function";
            if (scope.startsWith("support.function.")) return "syntax-builtin";
            if (scope.startsWith("variable.language.register.")) return "syntax-register";
            if (scope.startsWith("keyword.operator.")) return "syntax-operator";
            if (scope.startsWith("keyword.")) return "syntax-keyword";
            if (scope.startsWith("meta.brace.")) return "syntax-bracket";
            return "";
        }

        function renderRegion(source, start, rule) {
            const opening = matchAt(rule.begin, source, start);
            if (!opening) return null;

            let cursor = start + opening[0].length;
            let segmentStart = start;
            let html = "";
            const regionClass = classForScope(rule.scope);

            while (cursor < source.length) {
                let nestedMatch = false;
                for (const nested of rule.nested) {
                    const match = matchAt(nested.match, source, cursor);
                    if (match) {
                        html += escapeHtml(source.slice(segmentStart, cursor));
                        const nestedClass = classForScope(nested.scope);
                        html += nestedClass
                            ? `<span class="${nestedClass}">${escapeHtml(match[0])}</span>`
                            : escapeHtml(match[0]);
                        cursor += match[0].length;
                        segmentStart = cursor;
                        nestedMatch = true;
                        break;
                    }

                    const nestedOpening = matchAt(nested.begin, source, cursor);
                    if (!nestedOpening || !nested.end) continue;

                    let endIndex = cursor + nestedOpening[0].length;
                    let closing = null;
                    while (endIndex < source.length) {
                        closing = matchAt(nested.end, source, endIndex);
                        if (closing) break;
                        endIndex++;
                    }

                    html += escapeHtml(source.slice(segmentStart, cursor));
                    if (closing && nested.scope.startsWith("meta.embedded.")) {
                        const innerStart = cursor + nestedOpening[0].length;
                        html += `<span class="syntax-embedded"><span class="syntax-bracket">${escapeHtml(nestedOpening[0])}</span>`;
                        html += highlight(source.slice(innerStart, endIndex));
                        html += `<span class="syntax-bracket">${escapeHtml(closing[0])}</span></span>`;
                        cursor = endIndex + closing[0].length;
                    } else if (closing) {
                        html += escapeHtml(source.slice(cursor, endIndex + closing[0].length));
                        cursor = endIndex + closing[0].length;
                    } else {
                        html += escapeHtml(source.slice(cursor));
                        cursor = source.length;
                    }
                    segmentStart = cursor;
                    nestedMatch = true;
                    break;
                }
                if (nestedMatch) continue;

                const closing = matchAt(rule.end, source, cursor);
                if (closing) {
                    html += escapeHtml(source.slice(segmentStart, cursor));
                    html += escapeHtml(closing[0]);
                    cursor += closing[0].length;
                    html = regionClass ? `<span class="${regionClass}">${html}</span>` : html;
                    return { html, end: cursor };
                }
                cursor++;
            }

            html += escapeHtml(source.slice(segmentStart, cursor));
            html = regionClass ? `<span class="${regionClass}">${html}</span>` : html;
            return { html, end: cursor };
        }

        function highlight(source) {
            let result = "";
            let index = 0;

            while (index < source.length) {
                let token = null;

                for (const rule of rules) {
                    if (rule.begin) {
                        const region = renderRegion(source, index, rule);
                        if (region) {
                            result += region.html;
                            index = region.end;
                            token = { consumed: true };
                            break;
                        }
                        continue;
                    }

                    const match = matchAt(rule.match, source, index);
                    if (!match || !match[0].length) continue;
                    const isGenericVariable = rule.scope.startsWith("variable.other.");
                    if (!token || (token.isGenericVariable && !isGenericVariable)) {
                        token = { match, scope: rule.scope, isGenericVariable };
                    }
                    if (!isGenericVariable) break;
                }

                if (token && token.consumed) continue;
                if (token) {
                    const tokenClass = classForScope(token.scope);
                    result += tokenClass
                        ? `<span class="${tokenClass}">${escapeHtml(token.match[0])}</span>`
                        : escapeHtml(token.match[0]);
                    index += token.match[0].length;
                } else {
                    result += escapeHtml(source[index]);
                    index++;
                }
            }

            return result;
        }

        return highlight;
    }

    function getEditorSource() {
        return editor.textContent.replace(/\r\n?/g, "\n");
    }

    function selectionOffset(node, offset) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.setEnd(node, offset);
        return range.toString().length;
    }

    function captureEditorSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return null;
        const isInsideEditor = (node) => node === editor || editor.contains(node);
        if (!isInsideEditor(selection.anchorNode) || !isInsideEditor(selection.focusNode)) return null;
        return {
            anchor: selectionOffset(selection.anchorNode, selection.anchorOffset),
            focus: selectionOffset(selection.focusNode, selection.focusOffset)
        };
    }

    function textPosition(offset) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        let remaining = offset;
        let node;
        let lastNode = null;
        while ((node = walker.nextNode())) {
            if (remaining < node.textContent.length) return { node, offset: remaining };
            remaining -= node.textContent.length;
            lastNode = node;
        }
        if (lastNode) return { node: lastNode, offset: lastNode.textContent.length };
        return { node: editor, offset: editor.childNodes.length };
    }

    function restoreEditorSelection(selectionOffsets) {
        const selection = window.getSelection();
        if (!selection) return;
        const anchor = textPosition(selectionOffsets.anchor);
        const focus = textPosition(selectionOffsets.focus);
        selection.removeAllRanges();
        if (selection.setBaseAndExtent) {
            selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
            return;
        }

        const range = document.createRange();
        if (selectionOffsets.anchor <= selectionOffsets.focus) {
            range.setStart(anchor.node, anchor.offset);
            range.setEnd(focus.node, focus.offset);
        } else {
            range.setStart(focus.node, focus.offset);
            range.setEnd(anchor.node, anchor.offset);
        }
        selection.addRange(range);
    }

    function refreshEditor(preserveSelection) {
        const selectionOffsets = preserveSelection ? captureEditorSelection() : null;
        const scrollTop = editor.scrollTop;
        const scrollLeft = editor.scrollLeft;
        const source = getEditorSource();
        editor.innerHTML = highlightSource(source);
        lineNumbers.textContent = Array.from(
            { length: source.split("\n").length },
            (_, index) => index + 1
        ).join("\n");
        editor.scrollTop = scrollTop;
        editor.scrollLeft = scrollLeft;
        lineNumbers.scrollTop = scrollTop;
        if (selectionOffsets && document.activeElement === editor) {
            restoreEditorSelection(selectionOffsets);
        }
    }

    function insertTextAtSelection(text) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if ((range.startContainer !== editor && !editor.contains(range.startContainer))
            || (range.endContainer !== editor && !editor.contains(range.endContainer))) {
            return;
        }

        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStart(textNode, textNode.length);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function showConnection(connected, message) {
        runStatus.textContent = message;
        connectionState.lastChild.textContent = connected ? " Compiler lokal siap" : " Compiler belum terhubung";
        statusIndicator.classList.toggle("status-offline", !connected);
        connectionState.classList.toggle("connection-offline", !connected);
    }

    async function checkConnection() {
        if (isGitHubPages) {
            showConnection(false, "Compiler tidak tersedia pada hosting statis");
            runStatus.textContent = "Compiler tidak tersedia pada hosting statis";
            outputState.textContent = "Hosting statis";
            runOutput.textContent = "GitHub Pages hanya meng-host editor dan panduan; kode tidak dapat dijalankan online.\n\nUntuk menjalankan secara lokal, instal Python dan GCC, unduh repositori Gampil, lalu dari folder web jalankan:\npython .\\playground_server.py\nBuka http://127.0.0.1:8765.";
            runButton.disabled = true;
            runButton.title = "GitHub Pages tidak menjalankan compiler Gampil.";
            return;
        }

        try {
            const response = await fetch("/api/status", { cache: "no-store" });
            if (!response.ok) throw new Error("Server lokal tidak merespons.");
            const status = await response.json();
            if (!status.compiler_available) throw new Error(status.message || "Compiler Gampil tidak ditemukan.");
            showConnection(true, "Compiler lokal siap");
        } catch {
            showConnection(false, "Jalankan python .\\playground_server.py dari folder web");
        }
    }

    async function runProgram() {
        if (isGitHubPages) return;

        runButton.disabled = true;
        runButton.classList.add("is-running");
        runStatus.textContent = "Mengompilasi dan menjalankan...";
        outputState.textContent = "Sedang berjalan";
        runOutput.textContent = "Menjalankan compiler Gampil lokal...";

        try {
            const response = await fetch("/api/run", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source: getEditorSource() })
            });
            const result = await response.json();
            if (!response.ok && !result.output) {
                throw new Error(result.error || "Gagal menghubungi compiler lokal.");
            }
            runOutput.textContent = result.output || "(Program selesai tanpa output)";
            if (result.ok) {
                runStatus.textContent = `Selesai · exit code ${result.exit_code}`;
                outputState.textContent = `Berhasil · exit code ${result.exit_code}`;
            } else {
                runStatus.textContent = "Compiler menemukan error";
                outputState.textContent = "Gagal";
            }
        } catch (error) {
            runOutput.textContent = `${error.message}\n\nPastikan server lokal berjalan dengan:\npython .\\playground_server.py`;
            runStatus.textContent = "Server lokal tidak tersedia";
            outputState.textContent = "Tidak dapat dijalankan";
        } finally {
            runButton.disabled = false;
            runButton.classList.remove("is-running");
        }
    }

    let isComposing = false;
    editor.addEventListener("beforeinput", (event) => {
        if (event.inputType !== "insertText" || typeof event.data !== "string") return;
        const selection = window.getSelection();
        if (!selection || !selection.isCollapsed || !selection.anchorNode) return;
        if (selection.anchorNode !== editor && !editor.contains(selection.anchorNode)) return;

        const source = getEditorSource();
        const caretOffset = selectionOffset(selection.anchorNode, selection.anchorOffset);
        if (!source.endsWith("\n") || caretOffset !== source.length) return;

        event.preventDefault();
        insertTextAtSelection(event.data);
    });
    editor.addEventListener("input", () => {
        if (!isComposing) refreshEditor(true);
    });
    editor.addEventListener("compositionstart", () => {
        isComposing = true;
    });
    editor.addEventListener("compositionend", () => {
        isComposing = false;
        refreshEditor(true);
    });
    editor.addEventListener("scroll", () => {
        lineNumbers.scrollTop = editor.scrollTop;
    });
    editor.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            runProgram();
            return;
        }
        if (event.key === "Tab") {
            event.preventDefault();
            insertTextAtSelection("    ");
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            insertTextAtSelection("\n");
        }
    });
    editor.addEventListener("paste", (event) => {
        if (!event.clipboardData) return;
        event.preventDefault();
        insertTextAtSelection(event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
    });
    runButton.addEventListener("click", runProgram);

    refreshEditor();
    checkConnection();
    fetch("/gampil.tmLanguage.json", { cache: "no-store" })
        .then((response) => {
            if (!response.ok) {
                throw new Error(`Grammar Gampil tidak dapat dimuat (HTTP ${response.status}).`);
            }
            return response.json();
        })
        .then((grammar) => {
            highlightSource = createGrammarHighlighter(grammar);
            syntaxStatus.title = `Syntax highlighting aktif: ${grammar.name}.`;
            refreshEditor();
        })
        .catch((error) => {
            syntaxStatus.textContent = "Grammar gagal";
            syntaxStatus.classList.add("syntax-error");
            syntaxStatus.title = error.message;
            console.error("Grammar TextMate Gampil gagal dimuat.", error);
        });
})();
