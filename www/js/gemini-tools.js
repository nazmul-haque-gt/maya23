/**
 * gemini-tools.js - Gemini Live API Function Declarations & Tool Execution Handler
 * Connects voice instructions directly to the To-Do & Note store.
 */

const GEMINI_FUNCTION_DECLARATIONS = [
  {
    name: 'add_todo',
    description: 'Add a new to-do task or reminder to the user\'s to-do list.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'The title or short summary of the task (e.g. "Buy groceries", "Call Dr. Smith")'
        },
        description: {
          type: 'string',
          description: 'Optional additional details or notes for the task'
        },
        category: {
          type: 'string',
          description: 'Category name (e.g. "Personal", "Work", "Shopping", "Urgent")'
        },
        priority: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'urgent'],
          description: 'Priority level of the task'
        },
        dueDate: {
          type: 'string',
          description: 'Due date in YYYY-MM-DD format, or relative date description'
        }
      },
      required: ['title']
    }
  },
  {
    name: 'list_todos',
    description: 'Retrieve current to-do items from the list.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'pending', 'completed', 'today'],
          description: 'Filter by task completion status'
        },
        category: {
          type: 'string',
          description: 'Optional category filter'
        }
      }
    }
  },
  {
    name: 'complete_todo',
    description: 'Mark a task as completed in the to-do list.',
    parameters: {
      type: 'object',
      properties: {
        task_identifier: {
          type: 'string',
          description: 'Keyword, title, or substring of the task to mark as completed'
        }
      },
      required: ['task_identifier']
    }
  },
  {
    name: 'delete_todo',
    description: 'Delete or remove a task from the to-do list.',
    parameters: {
      type: 'object',
      properties: {
        task_identifier: {
          type: 'string',
          description: 'Keyword or title of the task to delete'
        }
      },
      required: ['task_identifier']
    }
  },
  {
    name: 'save_note',
    description: 'Write down and store a note, memo, thought, or text dictation.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short title or subject of the note'
        },
        content: {
          type: 'string',
          description: 'The main text or content of the note to store'
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Keywords or tags associated with this note'
        }
      },
      required: ['content']
    }
  },
  {
    name: 'get_notes',
    description: 'Retrieve stored notes or search through them.',
    parameters: {
      type: 'object',
      properties: {
        search: {
          type: 'string',
          description: 'Keyword to search within notes'
        }
      }
    }
  },
  {
    name: 'search_web',
    description: 'Search the live internet for current, up-to-date information — news, prices, facts, weather, recent events, or anything that might have changed since training. Always use this instead of guessing when the user asks about something current or time-sensitive.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query. Keep it short and specific, like a real search engine query.'
        },
        topic: {
          type: 'string',
          enum: ['general', 'news'],
          description: 'Use "news" for breaking news or recent events, "general" for everything else.'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'get_current_time_and_date',
    description: 'Get current date, time, day of the week, and timezone.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'list_alarms',
    description: 'Retrieve all alarms currently set in the application, including their status, time, and label.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'set_alarm',
    description: 'Set a new alarm at a specific 24-hour time.',
    parameters: {
      type: 'object',
      properties: {
        time: {
          type: 'string',
          description: 'The time to trigger the alarm in 24-hour HH:MM format (e.g. "07:30", "15:45")'
        },
        label: {
          type: 'string',
          description: 'A descriptive name or label for the alarm (e.g. "Morning Wakeup", "Standup Call")'
        },
        repeatDays: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Days of the week the alarm should repeat (1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat, 7=Sun)'
        }
      },
      required: ['time']
    }
  },
  {
    name: 'toggle_alarm',
    description: 'Enable or disable (turn off) an alarm based on its time or label.',
    parameters: {
      type: 'object',
      properties: {
        alarm_identifier: {
          type: 'string',
          description: 'The specific alarm time (e.g. "07:30") or alarm label (e.g. "Wakeup") to modify'
        },
        enabled: {
          type: 'boolean',
          description: 'Set to true to enable the alarm, or false to disable/turn it off'
        }
      },
      required: ['alarm_identifier', 'enabled']
    }
  },
  {
    name: 'delete_alarm',
    description: 'Delete or remove an alarm from the schedule completely.',
    parameters: {
      type: 'object',
      properties: {
        alarm_identifier: {
          type: 'string',
          description: 'The alarm time (e.g. "07:30") or alarm label to completely delete'
        }
      },
      required: ['alarm_identifier']
    }
  },
  {
    name: 'list_vocabulary_books',
    description: 'List the vocabulary/word-list PDF books the user has imported into their Learn library, so you know what is available to teach from.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_vocabulary_progress',
    description: 'Get the last page and word the user learned in a given vocabulary book, so you can resume teaching from exactly where they left off (e.g. when they say "continue" or "pick up where I left off").',
    parameters: {
      type: 'object',
      properties: {
        book_identifier: {
          type: 'string',
          description: 'Title or partial title of the book to check progress for. If omitted, uses the most recently studied book.'
        }
      }
    }
  },
  {
    name: 'get_vocabulary_words',
    description: 'Fetch the extracted text (words and definitions) for a page range of a vocabulary book, so you can read/teach those words to the user. Always call this before teaching new pages, and prefer small ranges (about 3-5 pages) per call.',
    parameters: {
      type: 'object',
      properties: {
        book_identifier: {
          type: 'string',
          description: 'Title or partial title of the book to read from. If omitted, uses the most recently studied book.'
        },
        start_page: {
          type: 'integer',
          description: 'First page number to fetch (1-indexed).'
        },
        end_page: {
          type: 'integer',
          description: 'Last page number to fetch, inclusive. Keep the range small (e.g. start_page to start_page+4).'
        }
      },
      required: ['start_page', 'end_page']
    }
  },
  {
    name: 'update_vocabulary_progress',
    description: 'Save the last page and last word the user has just finished learning in a vocabulary book. Call this after finishing teaching a batch of words, or whenever the user wants to stop, so progress is remembered for next time (even the next day).',
    parameters: {
      type: 'object',
      properties: {
        book_identifier: {
          type: 'string',
          description: 'Title or partial title of the book being studied. If omitted, uses the most recently studied book.'
        },
        last_page: {
          type: 'integer',
          description: 'The page number the user just finished (or is currently on).'
        },
        last_word: {
          type: 'string',
          description: 'The last word taught on that page, so teaching can resume mid-page if needed.'
        }
      },
      required: ['last_page']
    }
  }
];

class GeminiToolsExecutor {
  constructor(todoStore, vocabStore) {
    this.store = todoStore || window.todoStore;
    this.vocabStore = vocabStore || window.vocabStore;
    this.onActionExecuted = null; // Callback for UI notifications
    this.googleApiKey = ''; // Set from appSettings.googleApiKey
    this.googleSearchEngineId = ''; // Set from appSettings.googleSearchEngineId (cx)
  }

  // Resolve a book by title keyword, or fall back to the most recently
  // studied book (by progress.updatedAt), or the most recently added book.
  async _resolveBook(identifier) {
    const books = await this.vocabStore.getBooks();
    if (!books.length) return null;

    if (identifier && identifier.trim()) {
      const q = identifier.toLowerCase().trim();
      const match = books.find(b => b.title.toLowerCase().includes(q));
      if (match) return match;
    }

    // Fall back to most recently studied book
    const progresses = await Promise.all(books.map(b => this.vocabStore.getProgress(b.id)));
    let best = null;
    progresses.forEach((p, i) => {
      if (p && p.updatedAt) {
        if (!best || new Date(p.updatedAt) > new Date(best.updatedAt)) {
          best = { ...p, book: books[i] };
        }
      }
    });
    if (best) return best.book;

    // Otherwise, most recently added book
    return [...books].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
  }

  getToolsDeclaration() {
    // Note: we intentionally do NOT declare the built-in `google_search` tool here.
    // Mixing Gemini's built-in search grounding with custom function_declarations
    // is unreliable on the Live API, and its results can lag behind the actual
    // live web. Instead, `search_web` below calls the Google Custom Search JSON API
    // directly from the app, so results are always fresh.
    return [
      {
        function_declarations: GEMINI_FUNCTION_DECLARATIONS
      }
    ];
  }

  async executeTool(name, args = {}) {
    console.log(`🛠️ Executing Gemini Tool: [${name}]`, args);
    let result = { success: false };

    try {
      switch (name) {
        case 'add_todo': {
          let dueDate = args.dueDate || '';
          // Resolve relative dates like "today", "tomorrow"
          if (dueDate.toLowerCase() === 'today') {
            dueDate = new Date().toISOString().split('T')[0];
          } else if (dueDate.toLowerCase() === 'tomorrow') {
            const tom = new Date();
            tom.setDate(tom.getDate() + 1);
            dueDate = tom.toISOString().split('T')[0];
          }

          const todo = this.store.addTodo({
            title: args.title,
            description: args.description || '',
            category: args.category || 'Personal',
            priority: args.priority || 'medium',
            dueDate: dueDate
          });

          result = {
            success: true,
            message: `Task "${todo.title}" added to your to-do list.`,
            todo: todo
          };

          if (this.onActionExecuted) {
            this.onActionExecuted('add_todo', `Added task: "${todo.title}"`);
          }
          break;
        }

        case 'list_todos': {
          const todos = this.store.getTodos({
            status: args.status || 'pending',
            category: args.category || 'all'
          });

          result = {
            success: true,
            totalCount: todos.length,
            todos: todos.map(t => ({
              id: t.id,
              title: t.title,
              category: t.category,
              priority: t.priority,
              dueDate: t.dueDate,
              completed: t.completed
            }))
          };
          break;
        }

        case 'complete_todo': {
          const keyword = args.task_identifier;
          const found = this.store.findTodoByTitle(keyword);
          if (found) {
            const updated = this.store.updateTodo(found.id, { completed: true });
            result = {
              success: true,
              message: `Marked "${updated.title}" as completed.`,
              todo: updated
            };
            if (this.onActionExecuted) {
              this.onActionExecuted('complete_todo', `Completed: "${updated.title}"`);
            }
          } else {
            result = {
              success: false,
              message: `Could not find a task matching "${keyword}".`
            };
          }
          break;
        }

        case 'delete_todo': {
          const keyword = args.task_identifier;
          const found = this.store.findTodoByTitle(keyword);
          if (found) {
            this.store.deleteTodo(found.id);
            result = {
              success: true,
              message: `Deleted task "${found.title}".`
            };
            if (this.onActionExecuted) {
              this.onActionExecuted('delete_todo', `Deleted task: "${found.title}"`);
            }
          } else {
            result = {
              success: false,
              message: `Could not find a task matching "${keyword}" to delete.`
            };
          }
          break;
        }

        case 'save_note': {
          const note = this.store.addNote({
            title: args.title || 'Voice Note',
            content: args.content,
            tags: args.tags || ['Voice']
          });
          result = {
            success: true,
            message: `Note "${note.title}" saved.`,
            note: note
          };
          if (this.onActionExecuted) {
            this.onActionExecuted('save_note', `Saved note: "${note.title}"`);
          }
          break;
        }

        case 'get_notes': {
          const notes = this.store.getNotes({ search: args.search || '' });
          result = {
            success: true,
            totalCount: notes.length,
            notes: notes.slice(0, 10)
          };
          break;
        }

        case 'search_web': {
          if (!this.googleApiKey || !this.googleApiKey.trim() || !this.googleSearchEngineId || !this.googleSearchEngineId.trim()) {
            result = {
              success: false,
              message: 'No web search API key is configured. Ask the user to add a free Google Search API key and Search Engine ID in Settings > Live Web Search.'
            };
            break;
          }

          try {
            const params = new URLSearchParams({
              key: this.googleApiKey.trim(),
              cx: this.googleSearchEngineId.trim(),
              q: args.query,
              num: '5'
            });

            const response = await fetch(`https://www.googleapis.com/customsearch/v1?${params.toString()}`, {
              method: 'GET'
            });

            if (!response.ok) {
              const errText = await response.text().catch(() => '');
              result = {
                success: false,
                message: `Web search failed (HTTP ${response.status}). ${errText}`.trim()
              };
              break;
            }

            const data = await response.json();
            result = {
              success: true,
              answer: null,
              results: (data.items || []).slice(0, 5).map(r => ({
                title: r.title,
                url: r.link,
                content: r.snippet
              }))
            };

            if (this.onActionExecuted) {
              this.onActionExecuted('search_web', `Searched the web: "${args.query}"`);
            }
          } catch (fetchErr) {
            result = {
              success: false,
              message: `Could not reach the web search service: ${fetchErr.message}`
            };
          }
          break;
        }

        case 'get_current_time_and_date': {
          const now = new Date();
          result = {
            success: true,
            formatted: now.toLocaleString(),
            date: now.toISOString().split('T')[0],
            dayOfWeek: now.toLocaleDateString('en-US', { weekday: 'long' }),
            time: now.toLocaleTimeString(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
          };
          break;
        }

        case 'list_alarms': {
          const alarms = this.store.getAlarms();
          result = {
            success: true,
            totalCount: alarms.length,
            alarms: alarms.map(a => ({
              id: a.id,
              time: a.time,
              label: a.label,
              repeatDays: a.repeatDays,
              enabled: a.enabled
            }))
          };
          break;
        }

        case 'set_alarm': {
          const alarm = this.store.addAlarm({
            time: args.time,
            label: args.label || 'Voice Alarm',
            repeatDays: args.repeatDays || []
          });
          result = {
            success: true,
            message: `Alarm set for ${alarm.time} ${alarm.label ? 'with label "' + alarm.label + '"' : ''}.`,
            alarm: alarm
          };
          if (this.onActionExecuted) {
            this.onActionExecuted('set_alarm', `Alarm set: ${alarm.time} (${alarm.label})`);
          }
          break;
        }

        case 'toggle_alarm': {
          const identifier = args.alarm_identifier.toLowerCase().trim();
          const enabled = args.enabled;
          const alarms = this.store.getAlarms();
          const found = alarms.find(a => 
            a.time.includes(identifier) || a.label.toLowerCase().includes(identifier)
          );

          if (found) {
            const updated = this.store.updateAlarm(found.id, { enabled });
            result = {
              success: true,
              message: `Alarm at ${updated.time} has been ${updated.enabled ? 'enabled' : 'disabled'}.`,
              alarm: updated
            };
            if (this.onActionExecuted) {
              this.onActionExecuted('toggle_alarm', `Alarm ${updated.time} ${updated.enabled ? 'Enabled' : 'Disabled'}`);
            }
          } else {
            result = {
              success: false,
              message: `Could not find an alarm matching "${args.alarm_identifier}" to modify.`
            };
          }
          break;
        }

        case 'delete_alarm': {
          const identifier = args.alarm_identifier.toLowerCase().trim();
          const alarms = this.store.getAlarms();
          const found = alarms.find(a => 
            a.time.includes(identifier) || a.label.toLowerCase().includes(identifier)
          );

          if (found) {
            this.store.deleteAlarm(found.id);
            result = {
              success: true,
              message: `Deleted alarm at ${found.time} (${found.label}).`
            };
            if (this.onActionExecuted) {
              this.onActionExecuted('delete_alarm', `Deleted alarm: ${found.time}`);
            }
          } else {
            result = {
              success: false,
              message: `Could not find an alarm matching "${args.alarm_identifier}" to delete.`
            };
          }
          break;
        }

        case 'list_vocabulary_books': {
          const books = await this.vocabStore.getBooks();
          if (!books.length) {
            result = {
              success: true,
              totalCount: 0,
              books: [],
              message: 'The user has not imported any vocabulary PDFs yet. Tell them to add one from the Learn tab.'
            };
            break;
          }
          const withProgress = await Promise.all(books.map(async b => {
            const p = await this.vocabStore.getProgress(b.id);
            return {
              title: b.title,
              totalPages: b.totalPages,
              approxWordCount: b.wordCount,
              lastPage: p.lastPage || 0,
              lastWord: p.lastWord || null
            };
          }));
          result = { success: true, totalCount: books.length, books: withProgress };
          break;
        }

        case 'get_vocabulary_progress': {
          const book = await this._resolveBook(args.book_identifier);
          if (!book) {
            result = { success: false, message: 'No vocabulary books found. The user needs to import a PDF from the Learn tab first.' };
            break;
          }
          const progress = await this.vocabStore.getProgress(book.id);
          result = {
            success: true,
            bookTitle: book.title,
            totalPages: book.totalPages,
            lastPage: progress.lastPage || 0,
            lastWord: progress.lastWord || null,
            nextPageToStart: (progress.lastPage || 0) + 1,
            message: progress.lastPage
              ? `Resume "${book.title}" from page ${progress.lastPage + 1} (last word taught: ${progress.lastWord || 'unknown'}).`
              : `No progress yet for "${book.title}". Start from page 1.`
          };
          break;
        }

        case 'get_vocabulary_words': {
          const book = await this._resolveBook(args.book_identifier);
          if (!book) {
            result = { success: false, message: 'No vocabulary books found. The user needs to import a PDF from the Learn tab first.' };
            break;
          }
          let startPage = Math.max(1, parseInt(args.start_page, 10) || 1);
          let endPage = Math.max(startPage, parseInt(args.end_page, 10) || startPage);
          endPage = Math.min(endPage, book.totalPages);
          // Cap range size so we never dump a huge chunk of text into context
          if (endPage - startPage > 9) endPage = startPage + 9;

          const pages = await this.vocabStore.getPageRange(book.id, startPage, endPage);
          if (!pages.length) {
            result = {
              success: false,
              message: `No extracted text found for pages ${startPage}-${endPage} of "${book.title}". The page range may be out of bounds (book has ${book.totalPages} pages).`
            };
            break;
          }
          result = {
            success: true,
            bookTitle: book.title,
            totalPages: book.totalPages,
            pages: pages.map(p => ({ pageNumber: p.pageNumber, text: p.text }))
          };
          break;
        }

        case 'update_vocabulary_progress': {
          const book = await this._resolveBook(args.book_identifier);
          if (!book) {
            result = { success: false, message: 'No vocabulary books found to save progress for.' };
            break;
          }
          const lastPage = Math.max(0, parseInt(args.last_page, 10) || 0);
          await this.vocabStore.setProgress(book.id, {
            lastPage,
            lastWord: args.last_word || ''
          });
          result = {
            success: true,
            message: `Saved progress for "${book.title}": page ${lastPage}${args.last_word ? ', last word "' + args.last_word + '"' : ''}.`
          };
          if (this.onActionExecuted) {
            this.onActionExecuted('update_vocabulary_progress', `Progress saved: "${book.title}" — page ${lastPage}`);
          }
          break;
        }

        default:
          result = { success: false, error: `Unknown tool: ${name}` };
      }
    } catch (err) {
      console.error(`Error executing tool ${name}:`, err);
      result = { success: false, error: err.message };
    }

    return result;
  }
}

window.GeminiToolsExecutor = GeminiToolsExecutor;
