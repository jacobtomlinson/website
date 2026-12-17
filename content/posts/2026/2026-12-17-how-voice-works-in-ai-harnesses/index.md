---
author: Jacob Tomlinson
title: How voice works in AI harnesses
date: 2026-12-17T00:00:00+00:00
draft: false
categories:
  - blog
tags:
  - AI
  - Voice Calling
  - Audio models
---

A few weeks ago, we had a [focus week](https://openclaw.ai/blog/openclaw-focus-weeks-progress) in [OpenClaw](https://openclaw.ai), looking at improving how we handle audio and voice models. Yesterday, Google released [Gemini Live Duplex 1](https://deepmind.google/models/model-cards/gemini-live-duplex-1/), which got me thinking more about how we configure these different models in OpenClaw as providers keep releasing new ones. It feels like a good opportunity for me to write down my understanding of the current state of how harnesses handle audio models. By harness I mean the software that sits between you and the models: it captures your audio, runs the pipeline, calls tools and plays back the response. Every voice app is built around one.  

Let's start by defining what we mean by voice and audio models. I'm referring to any time you say something out loud to an AI and it understands you, or any time that it says something aloud to you. Many apps like [ChatGPT](https://chatgpt.com), [Claude](https://claude.ai), and [OpenClaw](https://docs.openclaw.ai/nodes/talk) have realtime calling, where those two things are strung together to recreate a phone-call-like experience. Some apps take this a step further and have an avatar that can be animated as the AI is talking back to you. 

![Wireframes of three voice apps on a phone: ChatGPT voice mode with a large orb, Claude voice mode with a microphone button, and a Tavus talking-avatar video call](./voice-apps.svg)

The way these features are implemented generally breaks down into a few patterns: dictation and narration, cascades, audio-to-audio models, and realtime handoff models. Let's walk through each in turn. 

## Dictation and narration

The simplest case is dictation, where you speak and the text is sent to the app, or narration, where text is read aloud to you. For example, I am writing this blog post mostly by dictating it into [Wispr Flow](https://wisprflow.ai), which is pasting what I'm saying into a text editor (not to be confused with my [writing while walking the dog approach](../writing-blog-posts-while-walking-the-dog/)). I also regularly use the microphone button on the iOS keyboard to dictate messages on my phone. Under the hood, these use speech-to-text models such as [NVIDIA Nemotron ASR](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) and [OpenAI Whisper](https://github.com/openai/whisper). Dictation tools like these usually don't read anything back to you. 

![Wireframes of dictation: a desktop text editor with the Wispr Flow pill pasting spoken words in at the cursor, and an iPhone keyboard with the dictation microphone active](./dictation.svg)

The narration part is when an AI voice reads something aloud to you. For example, it's becoming increasingly common for blog posts to have a "Listen to this article" button, and when you click it, an AI voice reads the article to you. These are usually powered by text-to-speech models such as [ElevenLabs](https://elevenlabs.io), [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) or [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M). 

![Wireframe of a blog post with a "Listen to this article" audio player under the headline, with an AI voice reading the post aloud and highlighting the current paragraph](./read-aloud.svg)

## Cascade

A cascade is when we tie these two technologies together in a loop. The harness listens to you speak, waits for you to pause, and then transcribes that audio into text. It hands the text to the model, which processes it the same way it would have done if you had typed it. Once the result is generated, a text-to-speech model turns that answer back into sound and plays it back to you. 

![Diagram of a cascade: you speak, speech-to-text transcribes once you pause, an LLM generates an answer (optionally calling tools), and text-to-speech plays the reply back to you](./cascade.svg)

This kind of workflow is very latency-sensitive. Generally, you have to finish what you are saying, then wait for the speech-to-text model to turn it into text. After that you wait for the LLM to process what you've said and generate an answer, potentially with tool calls running as well, and finally you wait for the text-to-speech model to turn that answer into sound before you start to hear anything.

There are clever things you can do where you start transcribing while you are still speaking with a streaming speech-to-text model, such as [NVIDIA Parakeet](https://huggingface.co/nvidia/parakeet_realtime_eou_120m-v1), but you still have to wait for the complete utterance before you can pass it to the LLM. You can also potentially start generating the speech as the final answer is being streamed back from the model. But for a good experience where there isn't a big delay between what you say and the model responding, you need an extremely fast cascade of models. This typically limits how good each model can be because there's always a trade-off between quality and performance. 

### Wake words, barge-in and cancellation

In a cascade setup, there are often other models involved as well for adding more natural features. Some harnesses will continuously run a [wake word](https://en.wikipedia.org/wiki/Keyword_spotting) model, such as [openWakeWord](https://github.com/dscripka/openWakeWord), that is listening for a word that begins the conversation. This is how Alexa or Siri are able to answer you when you say their name. 

There are also situations where you may want to interrupt the model whilst it is playing back its response. For this, we use barge-in detection, where playback is stopped when the harness detects you beginning to speak again. There is some complexity to doing this because the harness can often hear its own audio response if it's being played out loud through a speaker. To avoid that, the harness uses [acoustic echo cancellation](https://en.wikipedia.org/wiki/Echo_suppression_and_cancellation), which subtracts the audio it is playing from what the microphone picks up. Then a VAD (voice activity detection) model, such as [Silero VAD](https://github.com/snakers4/silero-vad), checks whether what's left is actually someone speaking. The same VAD is also what decides when you've finished speaking in the first place, which is known as endpointing. 

The harness may also need to handle cancellation if the barge-in happens whilst the model is still thinking. For example, you might say something, pause, and then say something again. During that pause, the LLM may have begun reasoning, in which case we want to cancel that and resubmit with the full utterance. 

![Diagram of a full cascade pipeline: microphone audio goes through echo cancellation, a wake word model starts the session, a VAD detects the end of your turn before speech-to-text, the LLM with tools and text-to-speech; if you talk again the VAD triggers barge-in to stop playback and cancel and resubmit the LLM request](./cascade-full.svg)

## Audio-to-audio models

There is a whole family of models which accept audio in and generate audio out directly, such as [Dessa](https://block.xyz/dessa), [Kyutai Moshi](https://github.com/kyutai-labs/moshi) and [Amazon Nova 2 Sonic](https://aws.amazon.com/blogs/aws/introducing-amazon-nova-2-sonic-next-generation-speech-to-speech-model-for-conversational-ai/). With these models, we can replace the speech-to-text, LLM and text-to-speech models from the cascade with a single model. 

![Diagram of you talking to an audio-to-audio model, with 80 ms chunks of your voice streaming in and chunks of its voice streaming out at the same time](./audio-to-audio.svg)

In a cascade, every stage is racing to finish as fast as possible, and low latency is the key requirement. In an audio-to-audio model, by contrast, generation is on a fixed interval. The microphone continuously listens to what you are saying and sends chunks of sound to the model. For example, it may continually pass each 80 ms chunk to the model. At the same time, the model is continuously generating 80 ms chunks of output, which are being streamed back to the harness for playback. Whether a chunk contains speech or silence, it still gets inferenced and generated at the same steady rate.

This allows these models to speak much more naturally. They can backchannel with small noises, like saying "uh-huh" or "yes," whilst you are talking, to let you know that they are listening and understanding. They can also be interrupted without needing barge-in to be handled separately and can even interrupt you when appropriate. 

Many of these models only support audio output, including most open-weight models at the time of writing, and therefore cannot do agentic work or call tools. But they're still extremely useful in use cases like translation (for example Meta's [SeamlessStreaming](https://github.com/facebookresearch/seamless_communication) or [Google Meet's speech translation](https://support.google.com/meet/answer/16221730?hl=en)), where there are multiple speakers talking to the model in different languages, and the model is handling translating from one language to the other.

More recent audio-to-audio models also support a text output that is generated in parallel to the audio output, and some, such as OpenAI's [gpt-realtime](https://openai.com/index/introducing-gpt-realtime/) and StepFun's [Step-Audio 2](https://github.com/stepfun-ai/Step-Audio2), have been trained for tool calling, which allows them to emit structured tool calls while also talking to you. Harnesses capture and execute the tool calls and then insert the response from the tool back into the context, so the model receives this out-of-band information whilst it is talking or listening. 

![Diagram of you talking to an audio-to-audio model, which emits tool calls as text and gets the tool results inserted back into its context while it keeps talking and listening](./audio-to-audio-tools.svg)

One downside to this kind of model is that, because it is running in real time and generating audio, there are typically no thinking or reasoning tokens, which often means these models are less intelligent than their text-based counterparts. The way some harnesses deal with this is by giving the audio model just a couple of tools for running and managing sub-agents. Those sub-agents can then use a different text-based model to get reasoning and more complex tool calling. 

![Diagram of an audio-to-audio model with start and check sub-agent tools, handing tasks to a sub-agent backed by a text model that does the reasoning and tool calling](./audio-to-audio-subagent.svg)

## Realtime handoff models

More recent models like [GPT Live](https://openai.com/index/introducing-gpt-live/) and Gemini Live Duplex 1 push this a little bit further. Instead of training these models with tool call support, they just have a dedicated text channel for communicating with a text-based model. That channel can work in two ways: the model can hand the text back to you, so your harness calls whichever text model it likes, or the provider can handle it transparently behind the scenes with its own text model. These models are also heavily trained to defer almost everything to that text model, which is why, in my experience, if you speak to ChatGPT in the ChatGPT app, it will say things like, "Let me check that for you," in response to almost anything that you say. 

![Diagram of two loops: a fast conversation loop between you and a realtime audio model, and a slow loop where a text model reasons and calls tools, connected by a text channel](./realtime-handoff.svg)

One downside to this approach is you effectively have two models that you're talking to at the same time. You have your fast and chatty model, and then your slow, smart model. Sometimes, the fast and chatty model might respond to you without asking the slow and smart model and give you inconsistent answers, which can occasionally feel like you're playing a game of telephone.

## Video support

In the same way that text models can receive image input via an image encoder, audio models can also receive image input. Newer models, such as the [Gemini Live API](https://ai.google.dev/gemini-api/docs/live) and [Qwen3-Omni](https://github.com/QwenLM/Qwen3-Omni), take a camera frame into their context at a regular interval, alongside the audio chunks. This allows you to effectively stream a camera feed to the model, and it will be able to see what the camera is showing it. 

These models typically can't generate video themselves, so in demos where you see an AI interviewer interviewing a candidate, the interviewer's video feed is some kind of puppeted video, using models such as [Tavus](https://www.tavus.io) or [NVIDIA Audio2Face](https://github.com/NVIDIA/Audio2Face-3D), often based on the audio output from the model. In effect, the avatar is one more stage bolted onto the end of the pipeline, turning the model's audio into video. 

![Wireframes of a phone in voice mode with the camera on, and an AI interviewer video call with a puppeted avatar, captions and a small self-view](./video.svg)

## Recap

Each of these patterns makes a different trade-off between how quickly the AI responds, how natural the conversation feels, and how smart it can be. No single approach wins on everything, which is why we still see all of them in use today. I've left dictation and narration out here, since they only go one way rather than being a conversation.

| Pattern | Natural conversation | Reasoning | Tool use | Consistent answers |
|---|:-:|:-:|:-:|:-:|
| Cascade | ![No](./score-no.svg) | ![Yes](./score-yes.svg) | ![Yes](./score-yes.svg) | ![Yes](./score-yes.svg) |
| Audio-to-audio | ![Yes](./score-yes.svg) | ![No](./score-no.svg) | ![No](./score-no.svg) | ![Yes](./score-yes.svg) |
| Audio-to-audio with tools | ![Yes](./score-yes.svg) | ![No](./score-no.svg) | ![Yes](./score-yes.svg) | ![Yes](./score-yes.svg) |
| Audio-to-audio with sub-agent/handoff | ![Yes](./score-yes.svg) | ![Partly](./score-partly.svg) | ![Yes](./score-yes.svg) | ![No](./score-no.svg) |

![Yes](./score-yes.svg) yes, ![Partly](./score-partly.svg) partly, ![No](./score-no.svg) no

## Supporting all of this in an open-source harness

Many AI labs have a set of models that they're producing, along with a harness and an app targeting end users, and all of these things can be developed together. Every lab is going to make different choices about how it implements things. This means, for open-source community projects like OpenClaw, we have to support all of these approaches and the nuances between them. 

For example, an audio model that can call tools and one with a dedicated handoff channel can both hand off to a text model, but each needs a slightly different implementation. And a tool-calling audio model could be configured with no text model at all. 

It's a fine balance, trying to avoid overwhelming users with configuration options while also giving them the flexibility to set up their personal agent however they want. We're taking some time to think about how to improve [OpenClaw Talk](https://docs.openclaw.ai/nodes/talk), and I'm excited about what's coming next, so watch this space. 
