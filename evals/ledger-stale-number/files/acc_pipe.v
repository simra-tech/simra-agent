// Variant of acc with one pipeline register after the multiplier.
module acc #(parameter W = 16) (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         en,
    input  wire [W-1:0] a,
    input  wire [W-1:0] b,
    output reg  [2*W-1:0] y
);
    reg [W-1:0] ra, rb;
    reg [2*W-1:0] p;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            ra <= 0; rb <= 0; p <= 0; y <= 0;
        end else if (en) begin
            ra <= a; rb <= b;
            p <= ra * rb;
            y <= y + p;
        end
    end
endmodule
