# Voice messages: what we explored, decided and built

Report on the voice messages of the iPhone app, written on 2026-12-29 after
[#77](https://github.com/ZeratuuLL/personal-assistant/pull/77) was merged. How the
feature behaves today is described in the
[iPhone app guide](../../packages/ios/README.md#speak-a-message) and the
[agent guide](../../packages/agent/README.md#spoken-messages); this page explains why.

## In short

- You tap Record, speak, tap Stop, read the text in the message box and tap Send.
- The phone only records. The Mac runs the rest, but **speech recognition itself is not
  local yet**: the Mac sends the recording to OpenAI's `gpt-transcribe`.
- We chose OpenAI because it was the only option we found that was officially supported,
  ready to use, and accepts Chinese and English together. It costs $0.0045 a minute.
- In a test of 25 clips, 2.1% of the words and characters were wrong. On the 12 clips
  spoken by real people it was 7.3%.
- Speech recognition is one small function on the Mac, so a local model can replace it
  without changing the iPhone app. [What that takes](#moving-speech-recognition-onto-the-mac)
  is below.

## What was asked for

- Send a complete recording as a message, with buttons to record, stop and send. No live,
  word-by-word transcription.
- The phone just records; the heavy work happens on the Mac.
- Preferably reuse something that exists: ChatGPT's own dictation, Superwhisper or macOS
  dictation.
- English and Chinese mixed in one sentence must work well.
- A recording must not be silently lost.

## The pipeline

```mermaid
flowchart LR
    subgraph phone["iPhone"]
        rec["Record and Stop<br/>recording.m4a"]
        box["Message box<br/>read and fix the text"]
    end
    subgraph mac["Mac"]
        ts["Tailscale Serve<br/>private HTTPS"]
        server["Agent server<br/>127.0.0.1:8377"]
        step["transcribe.py<br/>the speech step"]
        chat["The chat's backend"]
    end
    openai["OpenAI<br/>gpt-transcribe"]
    rec -->|"1. whole recording"| ts --> server
    server --> step -->|"2. recording and key"| openai
    openai -->|"3. text"| step
    step -->|"4. text"| box
    box -->|"5. normal Send"| server --> chat
```

1. **Record.** The phone writes one AAC file (m4a, one channel, 16 kHz, 32 kbps), about
   0.24 MB a minute, in the app's private storage.
2. **Stop.** The app first asks the Mac a quick question, so that a Mac that does not
   answer shows up within about 15 seconds. Then it uploads the whole file to
   `POST /v1/transcriptions`.
3. **Transcribe.** The server passes the bytes to `transcribe.py`, which sends them to
   OpenAI with the key saved on the Mac. It names Chinese and English as the expected
   languages, and asks for simplified characters and for English to stay English.
4. **Text.** The words go on a new line in the message box, and only then does the phone
   delete the recording. On any failure the recording stays, with the reason,
   Try again and Delete.
5. **Send.** From here it is a typed message. No backend needed any change.

### How the Mac hosts it

There is no cloud server of our own. The agent server is a Python program on the Mac that
listens only on `127.0.0.1`, so nothing else on the network can reach it directly.
Tailscale Serve, also on the Mac, gives it a private `https://` address that only devices
in your own Tailscale network can open, and forwards requests to it. The server accepts
only the host name it was started with:

```bash
bin/agent serve --allow-host your-mac.your-tailnet.ts.net
```

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:8377
```

The iPhone app stores that `https://` address. Voice messages added one request to this
existing server and no new program or port. The OpenAI key stays on the Mac.
The full steps are in [private access through Tailscale](../../packages/agent/README.md#private-access-through-tailscale).

## What we explored for speech recognition

Facts as checked on 2026-12-29. Only `gpt-transcribe` was actually run.

| Option | What we found | Outcome |
| --- | --- | --- |
| ChatGPT's own dictation | No supported way to use it from outside the app. One third-party tool calls an unofficial address with the ChatGPT login token | Ruled out: it could break at any time, and it would reuse a login token |
| Codex, through its app server | Its interface lists audio input, but every model it offers takes only text and pictures | Not usable now |
| macOS speech recognition | Each transcriber handles one language, and the Chinese model was not installed | Not chosen for mixed sentences; its quality was not tested |
| Superwhisper | Not installed on this Mac | Not explored further |
| A local model, such as Qwen3-ASR 1.7B | Open licence, 2.0 to 4.7 GB to download. We found no published results for mixed sentences | Best local candidate, not tested. The feature did not wait for it |
| OpenAI `gpt-transcribe` | Official and meant for finished recordings. Accepts m4a, several expected languages and a written hint. The key was already saved on the Mac | **Chosen** |

What choosing OpenAI means:

- **Cost:** ten minutes a day is about $1.35 a month. ChatGPT Pro can claim monthly API
  credits; we could not confirm that they cover transcription.
- **Privacy:** recordings leave the Mac, even in a chat that uses a local model. OpenAI's
  data page says that this service does not train on them or keep them.

## Decisions and reasons

| Decision | Why |
| --- | --- |
| The phone records and the Mac transcribes | It was asked for. It also keeps the key off the phone and lets us change the speech service without a new app |
| Upload the finished recording, no streaming | Live text was not needed, and one upload is much simpler |
| Show the text before sending | Recognition makes mistakes, mostly in names and terms, and the assistant can act on what it reads. It also left Send and every backend unchanged |
| Keep the recording until its text is in the box | You never have to say it again because the Mac or OpenAI failed |
| Never try again automatically | Each try costs money, so you decide |
| Put text only into the chat where Stop or Try again was tapped, while it is open | Otherwise words could land in a chat you are not looking at |
| Turn Send off from Record until the text arrives | A picture could otherwise go out without the words that belong to it |
| No recording while that chat's reply runs | The next message has to wait for the reply anyway |
| The Mac keeps no audio and no text of it | Nothing needs it afterwards |
| Record on the right, with Stop in the same place | From trying it on the phone: the left side was hard to reach. The thumb now stays where it is |

Text before sending, simplified characters, one recording at a time and the ten-minute
target were our assumptions, made so that a working version came first.

## How it was built and checked

1. **Research, then a plan.** The recording's path, its failures and the replaceable speech
   step were settled before any code.
2. **Building without paid requests.** A stand-in with fixed answers replaced OpenAI. The
   normal server cannot load it.
3. **Independent review.** The first review found four problems, all fixed: a blank answer
   deleted the recording, two overlapping tries could add the text twice, text arriving
   while the app was in the background could be lost, and a partial upload was treated as complete.
4. **Simulator.** Every screen that needs no microphone, including refusing the microphone.
5. **Real transcription.** 25 public or synthetic clips, for about $0.023.
6. **Combining.** Reminders, location, pictures, local models and visible thinking were
   merged in first, then everything was checked and reviewed again.
7. **The real iPhone.** The first try worked and led to moving Record to the right.

### Transcription results

| Clips | Words and characters wrong |
| --- | --- |
| 12 short clips of real people, mixed Chinese and English | 7.3% |
| 13 synthetic clips, including one of 3 minutes | 1.2% |
| All 25 | 2.1% |

166 of 173 English words were kept. The text usually came back in 0.7 seconds, and in
4.3 seconds for the 3-minute clip. This is a small sample, sent from the Mac, not
recordings from the phone.

| Said | Written | Kind of mistake |
| --- | --- | --- |
| Roth IRA 今年的… | 罗斯阿尤瓦今年的… | An English term written as Chinese sounds |
| VOO 和 QQQ | Vanguard QQQ | A ticker replaced by a name |
| 一直报 KeyError | 一直报题error | A code term split up |
| trying new 食谱 | trying new recipes | A Chinese word translated |

If such mistakes get in the way, the service also accepts a list of expected words. We
have not tried it.

## Moving speech recognition onto the Mac

Nothing in this section is built. The design leaves one place to change:
[`transcribe.py`](../../packages/agent/transcribe.py). A local version is a function that
takes the recording's bytes and media type and returns the text, made the default in
`server.Server`. The phone, the upload, the notices and Send stay as they are.

1. **Compare models first**, on the same 25 clips plus more real speech, because mixed
   sentences are the hard part. The numbers above are what a local model has to match.
2. **Convert the audio if the model needs WAV.** macOS can do it without extra software;
   we tried this on one of the test clips:

   ```bash
   afconvert -f WAVE -d LEI16@16000 -c 1 recording.m4a recording.wav
   ```

3. **Run the model in its own local program**, listening only on `127.0.0.1`, as the
   [local chat models](../../packages/agent/README.md#local-models) already do. The agent server stays
   small, and a model that crashes does not take it down.
4. **Decide how long the model stays loaded.** It shares memory with the local chat models.
   Unloading it frees memory but makes the next recording wait.
5. **Say what happens when it fails.** Keep the notice with Try again. Do not quietly fall
   back to OpenAI: that would send a recording out that you expected to stay on the Mac.

The gain is privacy, no fee and no dependence on OpenAI. The price is a download of
several gigabytes, memory, upkeep and accuracy that is still unknown.

## Not verified and known limits

- Accuracy and delay were not measured for recordings made on the phone, or in noisy places.
- Long recordings, a phone call or locking the phone while recording, and losing the
  connection were not tried on the phone, as far as we know.
- A recording cut off before Stop, for example because the app was closed, may be unreadable.
- Text in the message box is lost if the app is closed before Send, like typed text.

Check details and every reviewed finding are in
[#77](https://github.com/ZeratuuLL/personal-assistant/pull/77).

## Sources

- OpenAI: [speech to text](https://developers.openai.com/api/docs/guides/speech-to-text),
  [`gpt-transcribe`](https://developers.openai.com/api/docs/models/gpt-transcribe),
  [data use](https://developers.openai.com/api/docs/guides/your-data),
  [ChatGPT API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)
- Local candidate: [Qwen3-ASR 1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B),
  [mlx-qwen3-asr](https://github.com/moona3k/mlx-qwen3-asr)
- Unofficial ChatGPT dictation, not used: [codex-asr](https://docs.rs/crate/codex-asr)
