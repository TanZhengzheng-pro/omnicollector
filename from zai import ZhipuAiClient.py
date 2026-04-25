from zai import ZhipuAiClient

client = ZhipuAiClient(api_key="YOUR_API_KEY")

try:
    response = client.chat.completions.create(
        model="glm-4.6v",
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "video_url",
                        "video_url": {
                            # Use a direct, publicly accessible video file URL.
                            # mp4 is generally more compatible than mov.
                            "url": "https://cdn.bigmodel.cn/agent-demos/lark/113123.mp4"
                        }
                    },
                    {
                        "type": "text",
                        "text": "What is this video about?"
                    }
                ]
            }
        ],
        thinking={"type": "enabled"},
    )
    print(response.choices[0].message)
except Exception as e:
    print("Request failed:", e)
