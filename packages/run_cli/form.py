"""The command-line form: split one command line into literal words.

Audience: ``classify`` and anything that must decide whether text fits the form.

The form is deliberately much smaller than a shell's. Nothing is expanded, so a word is
exactly the text that was written, quotes removed:

- words are separated by unquoted spaces;
- text inside single quotes is literal and contains no line break;
- text inside double quotes is literal and contains no ``$``, backtick, backslash or line break;
- quoted and unquoted segments may adjoin within one word;
- outside quotes a word contains only ASCII letters, digits and ``- _ . / : , = + @ %``, plus
  two exceptions: a backslash immediately followed by a single quote is a literal single
  quote, and a backslash immediately followed by a line break counts as a space;
- every quote is closed.

Anything else is a ``FormError``, which callers report as an unsupported command.
"""
import string

_UNQUOTED = frozenset(string.ascii_letters + string.digits + "-_./:,=+@%")
_LINE_BREAKS = "\n\r"
_DOUBLE_QUOTE_FORBIDDEN = "$`\\" + _LINE_BREAKS


class FormError(ValueError):
    """The text is not in the command-line form. The message never echoes the text."""


def split(text) -> list[str]:
    """Return the words of ``text``; raise ``FormError`` when it is not in the form.

    Text that is not a string, or that holds no word at all, is also a ``FormError``.
    An empty quoted segment (``''``) is a word.
    """
    if not isinstance(text, str):
        raise FormError("the command is not text")
    words: list[str] = []
    current: list[str] = []
    in_word = False
    index, length = 0, len(text)
    while index < length:
        char = text[index]
        if char == " ":
            if in_word:
                words.append("".join(current))
                current, in_word = [], False
            index += 1
        elif char == "'":
            end = text.find("'", index + 1)
            if end < 0:
                raise FormError("a single quote is not closed")
            segment = text[index + 1:end]
            if any(mark in segment for mark in _LINE_BREAKS):
                raise FormError("a line break inside single quotes")
            current.append(segment)
            in_word = True
            index = end + 1
        elif char == '"':
            end = text.find('"', index + 1)
            if end < 0:
                raise FormError("a double quote is not closed")
            segment = text[index + 1:end]
            if any(mark in segment for mark in _DOUBLE_QUOTE_FORBIDDEN):
                raise FormError("a character that is not allowed inside double quotes")
            current.append(segment)
            in_word = True
            index = end + 1
        elif char == "\\":
            following = text[index + 1:index + 2]
            if following == "'":
                current.append("'")
                in_word = True
            elif following == "\n":
                if in_word:
                    words.append("".join(current))
                    current, in_word = [], False
            else:
                raise FormError("a backslash that is not allowed outside quotes")
            index += 2
        elif char in _UNQUOTED:
            current.append(char)
            in_word = True
            index += 1
        else:
            raise FormError("a character that is not allowed outside quotes")
    if in_word:
        words.append("".join(current))
    if not words:
        raise FormError("the command is empty")
    return words
