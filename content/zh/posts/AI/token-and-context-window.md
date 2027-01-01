---
title: "Token 和 Context Window：LLM 如何读取、计算和记住文本"
date: 2027-01-02T00:00:00+08:00
publishDate: 2027-01-02T00:00:00+08:00
description: "从 tokenizer、Token ID 和 embedding，到 Transformer、attention 与 Context Window，理解大模型如何读取、计算和记住文本。"
draft: false
author: VictorHong
authorEmoji: 🪶
image: "https://cos.jiahongw.com/posts/ai/20270102/token-context/cover.png"
hideToc: false
enableToc: true
enableTocContent: false
libraries: []
tags: ["AI", "Token", "LLM", "Transformer", "Context Window"]
categories: ["AI"]
type: post
---

## 先建立一个正确的直觉

把大模型想成一个只能处理“数字序列”的程序：

```text
人类文本
→ tokenizer 切分成 token
→ token 映射成 token ID
→ token ID 映射成向量
→ Transformer 处理整段序列
→ 输出下一个 token 的概率
→ 重复生成，直到结束
```

所以，模型眼中的文本不是“一个字一个字”地存在，而是一串整数。`token` 是模型处理语言的基本单位，`context window` 是一次计算最多能容纳的 token 总量。

<!--more-->

## 一、Token 到底是什么

### 1. Token 不是固定的字、词或字符

Token 可以是一个完整单词、单词的一部分、标点符号、空格和空格与单词的组合、一个或多个汉字、UTF-8 字节片段，也可以是对话结构或工具调用使用的特殊标记。

例如，同一段文字在不同模型中可能被切成不同的 token。下面的分割只是为了帮助理解，不是所有模型的固定结果：

```text
unhappiness → un + happiness
Hello, world! → Hello + , + world + !
```

模型的 tokenizer 决定最终如何切分。“一个英文单词约等于一个 token”或“一个汉字一定等于一个 token”都不是固定规则。

### 2. 为什么不直接按字或按词处理

如果按完整单词建立词表，词表会非常大，新词、拼写错误和专有名词也容易变成未知词。如果只按单个字符处理，词表虽然小，但序列会变长，计算成本也更高。

Subword tokenizer 取了中间方案：常见片段保留为整体，罕见词拆成更小的片段。这样既能控制词表规模，又能表达新词和未知字符串。

### 3. Tokenization 的基本流水线

现代 tokenizer 通常经历这些步骤：

1. **Normalization**：统一 Unicode、大小写、空格或其他文本形式
2. **Pre-tokenization**：先按空格、标点或规则切成较大的片段
3. **Tokenization model**：使用 BPE、WordPiece、Unigram 等算法继续切分
4. **Special tokens**：加入表示对话边界、文档结束、工具调用等结构的特殊 token
5. **Token ID**：把每个 token 映射成词表中的整数
6. **Decoding**：模型输出 token ID 后，再按照相反规则还原成人类文本

![Token 处理链路：文本如何变成模型可以计算的数字](https://cos.jiahongw.com/posts/ai/20270102/token-context/token-pipeline.png)

## 二、Token 如何进入模型内部

### 1. Token ID 不是语义本身

假设 tokenizer 把一句话变成：

```text
[314, 9821, 27, 640]
```

这些数字本身没有“大小关系”，314 也不比 27 更接近某个词。它们只是词表中的索引。

模型会先用 embedding table 把每个 ID 查成一个高维向量：

```text
token ID → embedding vector
```

向量才是后续神经网络真正处理的数值表示。

### 2. 模型如何知道 token 的顺序

“猫追狗”和“狗追猫”使用的 token 可能相同，但顺序不同，意义也不同。因此模型还需要位置信息。

Transformer 会把 token 表示和位置信息结合起来，再交给多层 self-attention 和前馈网络。位置编码的具体实现会因模型而异，但核心问题相同：让模型知道每个 token 在序列中的相对或绝对位置。

### 3. Attention 在做什么

可以把 self-attention 理解成：每个 token 在处理自己时，动态查看序列中哪些其他 token 与当前任务相关。

在非常简化的表达中，attention 会计算：

```text
当前 token 的 Query
与其他 token 的 Key 做匹配
→ 得到关注权重
→ 对其他 token 的 Value 加权汇总
```

所以，模型不是只看相邻的词，而是可以建立较远距离的关系。Transformer 架构的核心变化，就是用 attention 处理序列关系，而不依赖传统的循环结构或卷积结构。

### 4. 为什么模型是“预测下一个 token”

给定前面的 token 序列，模型会计算词表中每个候选 token 的概率：

```text
“今天的天气很”
→ 好：0.61
→ 冷：0.12
→ 热：0.08
→ …
```

然后根据解码策略选择一个 token，把它追加到序列末尾，再预测下一个 token。

最终的一段回答，本质上是很多次“根据已有 token 预测下一个 token”的循环。模型并不是先写完整答案再一次性输出。

## 三、Context Window 是什么

### 1. 它是一次计算的 token 容量

Context window 可以理解为模型一次能看到和处理的最大 token 数量。通常至少包含：

- system instructions
- 用户当前消息
- 多轮对话历史
- 工具定义
- 工具调用参数和返回结果
- RAG 检索到的文档片段
- 模型要生成的输出
- 某些模型的思考 token 或多模态输入 token

可以用一个简化公式表示：

```text
输入 token + 输出 token + 模型特有的额外 token ≤ context window 上限
```

不同厂商和模型对“额外 token”的统计方式不同，因此不能只把用户可见文字长度当成上下文占用量。

![Context Window：一次请求的 token 预算](https://cos.jiahongw.com/posts/ai/20270102/token-context/context-window.png)

### 2. Context window 不是永久记忆

如果一段历史被移出 context window，模型在下一次请求中就无法直接利用它，除非系统把它重新放回上下文、压缩成摘要、保存到外部数据库或 memory，或者通过检索再次取回。

因此，context window 是“当前工作台”，不是“永久记忆”。

### 3. 为什么多轮对话会越来越贵

最简单的聊天 API 通常会把历史消息和新消息一起发送：

```text
第 1 轮：system + user1
第 2 轮：system + user1 + assistant1 + user2
第 3 轮：system + user1 + assistant1 + user2 + assistant2 + user3
```

即使模型只输出很短的答案，输入上下文也可能越来越长。长对话会带来输入 token 增加、成本上升、attention 计算变重、延迟变高、更加接近 context window 上限，以及旧信息被截断、压缩或遗忘等现象。

Prompt caching 可以减少重复前缀的计算或计费，但它不会把 context window 变大，也不会自动解决上下文组织问题。

### 4. Context window 和 max output tokens 不是同一个概念

Context window 是整个请求可容纳的总 token 预算。Max output tokens 是允许模型最多生成多少输出 token。

例如，context window 是 100,000 tokens，输入已经占用 92,000 tokens，那么可用输出空间最多只剩约 8,000 tokens。即使 `max_output_tokens` 配置成 20,000，实际也不能突破总窗口。

不同模型可能对输入和输出采用不同的上限或计费方式，API 通常会通过 usage 字段返回实际统计。

## 四、Token 和 Context Window 的关系

Token 是计量单位，Context window 是容器容量。一篇文章、一个工具定义、十轮聊天记录和一张图片，最终都会消耗某种形式的上下文预算，但消耗量不一定与人类感知的字数成正比。

Tokenizer 可能把常见汉字、标点和重复片段压缩成不同长度的 token。英文、中文、代码、URL、表格、JSON 和随机 ID 的 token 密度也不同。

因此，“一 token 等于四个字符”只能当粗略估算。中文文本不能直接套英文换算。代码和 JSON 经常比普通自然语言更占 token。不同模型的 tokenizer 结果也可能不一样。

## 五、为什么会出现 Context Overflow

常见原因不是“文字太多”这么简单，而是所有输入部分加起来超过预算：

1. system prompt 太长
2. 工具定义过多或 schema 过于冗长
3. 多轮历史没有裁剪
4. 工具返回了完整日志、HTML 或大文件
5. RAG 一次塞入过多低相关文档
6. 预留的输出空间过大
7. 图片、音频、视频等多模态内容也占用上下文
8. 模型的实际上限低于产品界面宣传值

## 六、总结

人类文本先由 tokenizer 切分成 token，再映射为 token ID 和 embedding。Transformer 通过 attention 处理这些向量，反复预测下一个 token，最终生成回答。模型并不是直接“理解”字、句子或网页，而是在数字表示上进行计算。

Token 是模型处理信息的基本计量单位，影响输入输出长度、计算量和成本。Token ID 只是词表索引，真正进入神经网络计算的是 embedding 等向量表示。Attention 负责在当前序列中建立不同 token 之间的关系。Context window 是一次请求的总工作空间，不是永久记忆，也不等于模型的理解能力。

## 参考资料

1. [Hugging Face Tokenization Pipeline](https://huggingface.co/docs/tokenizers/main/guides/pipeline)
2. [Attention Is All You Need](https://arxiv.org/abs/1706.03762)
3. [OpenAI Tokenizer](https://platform.openai.com/tokenizer)
4. [Anthropic Token Counting](https://platform.claude.com/docs/en/build-with-claude/token-counting)
5. [Google Gemini Tokens](https://aistudio.google.com/docs/tokens)
6. [Lost in the Middle](https://arxiv.org/abs/2307.03172)
